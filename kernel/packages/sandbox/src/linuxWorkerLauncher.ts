/**
 * Trusted Linux launcher. No plugin code is loaded in this process.
 * Restrict the calling thread and exec Bun so all runtime threads inherit
 * both policies. Abort on unsupported kernels, ABIs and setup failures.
 * https://docs.kernel.org/userspace-api/landlock.html
 */
import { dlopen, ptr } from "bun:ffi";
import { existsSync, readFileSync, realpathSync } from "node:fs";

const root = realpathSync(process.argv[2]!);
const binary = realpathSync(process.execPath);
if (process.platform !== "linux" || !["arm64", "x64"].includes(process.arch)) throw Error("Unsupported worker ABI");
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
const musl = "/lib/ld-musl-" + arch + ".so.1";
const libc = dlopen(existsSync(musl) ? musl : "libc.so.6", {
  syscall: { args: ["i64", "i64", "i64", "i64", "i64"], returns: "i64" },
  open: { args: ["ptr", "i32"], returns: "i32" },
  close: { args: ["i32"], returns: "i32" },
  prctl: { args: ["i32", "u64", "u64", "u64", "u64"], returns: "i32" },
  execv: { args: ["ptr", "ptr"], returns: "i32" },
}).symbols;
const filter = dlopen("libseccomp.so.2", {
  seccomp_init: { args: ["u32"], returns: "ptr" },
  seccomp_syscall_resolve_name: { args: ["ptr"], returns: "i32" },
  seccomp_rule_add_array: { args: ["ptr", "u32", "i32", "u32", "ptr"], returns: "i32" },
  seccomp_load: { args: ["ptr"], returns: "i32" },
}).symbols;

function check(n: number | bigint, label: string) {
  if (n < 0) throw Error("Worker isolation unavailable: " + label);
  return Number(n);
}
const cstr = (s: string) => Buffer.from(s + "\0");
const args = [binary, "--no-env-file", "--no-install", "--smol", "run", process.argv[3]!].map(cstr);
const argv = new BigUint64Array([...args.map(a => BigInt(ptr(a))), 0n]);

// Landlock 3 covers filesystem operations through TRUNCATE. ABI 5 also
// mediates device ioctls. Don't grant write, create, link or truncate.
const CREATE = 444n, ADD = 445n, RESTRICT = 446n;
const abi = check(libc.syscall(CREATE, 0n, 0n, 1n, 0n), "Landlock ABI");
if (abi < 3) throw Error("Linux Landlock ABI 3 or newer is required");
const policy = new BigUint64Array([(1n << (abi >= 5 ? 16n : 15n)) - 1n]);
const fd = check(libc.syscall(CREATE, BigInt(ptr(policy)), 8n, 0n, 0n), "Landlock ruleset");
const EXEC = 1n, READ = 4n, LIST = 8n;
function grant(path: string, rights: bigint) {
  const dir = check(libc.open(cstr(path), 0x200000 /* O_PATH */ | 0x80000 /* O_CLOEXEC */), "open runtime path");
  const rule = Buffer.alloc(12);
  rule.writeBigUInt64LE(rights);
  rule.writeInt32LE(dir, 8);
  check(libc.syscall(ADD, BigInt(fd), 1n, BigInt(ptr(rule)), 0n), "Landlock rule");
  libc.close(dir);
}
grant(root, READ | LIST);
grant(binary, READ | EXEC);
// The trusted launcher runs the exact same executable. Permit only its
// mapped system libraries, never everything installed under /usr/lib.
const libraries = new Set<string>();
for (const line of readFileSync("/proc/self/maps", "utf8").split("\n")) {
  const path = line.split(/\s+/)[5];
  if (path && /^\/(?:usr\/)?lib(?:64)?\/[^\s]+\.so(?:\.[\d.]+)?$/.test(path)) libraries.add(path);
}
for (const path of libraries) grant(path, READ);
// Bun on glibc reads the main thread's stack bounds during startup. Resolve
// the file before exec so Landlock grants only this worker's own map.
if ([...libraries].some(path => path.endsWith("/libc.so.6"))) grant("/proc/self/maps", READ);
for (const path of [musl, "/lib64/ld-linux-x86-64.so.2", "/lib/ld-linux-aarch64.so.1"]) {
  if (existsSync(path)) grant(path, READ | EXEC);
}
for (const path of ["/etc/ld.so.cache", "/dev/urandom", "/dev/random", "/dev/null", "/proc/self/statm", "/proc/self/stat"]) {
  if (existsSync(path)) grant(path, READ);
}

// Default EPERM. No socket creation, connect, network configuration,
// io_uring, process tracing or namespace changes. Only allow thread clones.
const ALLOW = 0x7fff0000, ERRNO = 0x00050000;
const ctx = filter.seccomp_init(ERRNO | 1);
if (!ctx) throw Error("seccomp_init failed");
function rule(name: string, action = ALLOW, comparison?: Buffer) {
  const nr = filter.seccomp_syscall_resolve_name(cstr(name));
  if (nr < 0) return; // Not a syscall on this architecture.
  check(filter.seccomp_rule_add_array(ctx, action, nr, comparison ? 1 : 0, comparison ?? null), name);
}
for (const name of `
  read readv pread64 preadv write writev pwrite64 close close_range lseek
  open openat access faccessat faccessat2 fstat stat lstat newfstatat statx
  statfs fstatfs readlink readlinkat getcwd getdents64 fcntl dup dup2 dup3 pipe pipe2
  mmap mprotect munmap mremap madvise brk msync mincore
  execve exit exit_group getpid gettid getppid getuid geteuid getgid getegid getgroups
  getrandom uname sysinfo getrusage getrlimit sched_getaffinity sched_yield
  set_tid_address set_robust_list rseq arch_prctl prctl
  rt_sigaction rt_sigprocmask rt_sigreturn sigaltstack rt_sigtimedwait
  futex futex_waitv membarrier clock_gettime clock_getres gettimeofday time
  clock_nanosleep nanosleep restart_syscall poll ppoll select pselect6
  eventfd2 epoll_create epoll_create1 epoll_ctl epoll_wait epoll_pwait epoll_pwait2
  timerfd_create timerfd_settime timerfd_gettime getpeername getsockname getsockopt
  recvfrom recvmsg sendto sendmsg shutdown
`.trim().split(/\s+/)) rule(name);
const clone = Buffer.alloc(24); // scmp_arg_cmp { arg=0, MASKED_EQ, mask, value }
clone.writeUInt32LE(7, 4);
clone.writeBigUInt64LE(0x10000n, 8);
clone.writeBigUInt64LE(0x10000n, 16);
rule("clone", ALLOW, clone);
rule("clone3", ERRNO | 38); // Let libc use the filterable clone ABI.
// Bun probes nonblocking stdin with preadv2. Keep it denied, but report
// ENOSYS so Bun falls back to read() for the worker's control pipe.
rule("preadv2", ERRNO | 38);
const self = Buffer.alloc(24);
self.writeUInt32LE(4, 4); // SCMP_CMP_EQ: pid == 0
rule("prlimit64", ALLOW, self);
check(libc.prctl(38, 1n, 0n, 0n, 0n), "no_new_privs");
check(libc.syscall(RESTRICT, BigInt(fd), 0n, 0n, 0n), "Landlock enforcement");
libc.close(fd);
check(filter.seccomp_load(ctx), "seccomp enforcement");
libc.execv(args[0]!, argv);
throw Error("Cannot start confined worker");

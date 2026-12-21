import type { ExtensionHost } from "@airalogy/extension-host";
import { AI_GATEWAY_BACKENDS_POINT, OperationError } from "@airalogy/plugin-sdk";

// A client can select a provider, never an operation or a destination URL.
export function accountKeyProviders(host: ExtensionHost) {
  return host.activeExtensions(AI_GATEWAY_BACKENDS_POINT).flatMap(({ plugin_id, data }) => {
    const tier = host.getPlugin(plugin_id)?.definition.manifest.trust_tier;
    if ((tier !== "official_core" && tier !== "official_isolated") ||
        data.category !== "vendor_api" || !data.fixed_base_url ||
        typeof data.account_key_prefix !== "string" || !data.account_key_prefix ||
        typeof data.title !== "string" || typeof data.quick_connect_operation !== "string") return [];
    const operation = data.quick_connect_operation;
    const op = host.resolveOperationEntry(operation);
    const audit = op.spec.audit as { redact_input_paths?: string[] } | undefined;
    if (op.pluginId !== plugin_id || op.spec.target_level !== "organization" ||
        !audit?.redact_input_paths?.includes("api_key")) return [];
    return [{ plugin_id, provider: data.title, prefix: data.account_key_prefix, operation }];
  });
}

export function requireKeyProvider(host: ExtensionHost, pluginId: string) {
  const providers = accountKeyProviders(host).filter(p => p.plugin_id === pluginId);
  if (providers.length !== 1) {
    throw new OperationError("provider_unavailable", "This connection is unavailable in this lab.", { statusCode: 403 });
  }
  return providers[0]!;
}

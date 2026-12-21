/**
 * Autonomous relational schema migration for `airalogy.finance` (`plugin_finance`).
 */

import type { PluginSqlMigration } from "@airalogy/plugin-sdk";

export const FINANCE_SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_finance_relational",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_finance"`,
      `CREATE TABLE IF NOT EXISTS "plugin_finance"."member_roles" (
        org_id VARCHAR(128) NOT NULL,
        email VARCHAR(200) NOT NULL,
        roles_json TEXT NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        PRIMARY KEY (org_id, email)
      )`,
      `CREATE TABLE IF NOT EXISTS "plugin_finance"."funds" (
        fund_id VARCHAR(64) PRIMARY KEY,
        org_id VARCHAR(128) NOT NULL,
        fund_order INTEGER NOT NULL,
        name VARCHAR(255) NOT NULL,
        budget BIGINT NOT NULL,
        owner VARCHAR(200),
        deadline VARCHAR(32),
        receipts_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_finance_funds_org"
        ON "plugin_finance"."funds" (org_id, fund_order)`,
      `CREATE TABLE IF NOT EXISTS "plugin_finance"."bank_balances" (
        org_id VARCHAR(128) PRIMARY KEY,
        balance_date VARCHAR(32) NOT NULL,
        amount BIGINT NOT NULL,
        recorded_by VARCHAR(160) NOT NULL,
        updated_at VARCHAR(64) NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS "plugin_finance"."evidence_files" (
        org_id VARCHAR(128) NOT NULL,
        sha256 VARCHAR(80) NOT NULL,
        filename VARCHAR(255) NOT NULL,
        data_b64 TEXT NOT NULL,
        created_at VARCHAR(64) NOT NULL,
        PRIMARY KEY (org_id, sha256)
      )`,
      `CREATE TABLE IF NOT EXISTS "plugin_finance"."claims" (
        claim_id VARCHAR(64) PRIMARY KEY,
        org_id VARCHAR(128) NOT NULL,
        claim_order INTEGER NOT NULL,
        kind VARCHAR(64) NOT NULL,
        payee VARCHAR(255) NOT NULL,
        invoice VARCHAR(128) NOT NULL,
        owner VARCHAR(200) NOT NULL,
        status VARCHAR(32) NOT NULL,
        voucher VARCHAR(128),
        booked_on VARCHAR(32),
        evidence_sha256 VARCHAR(80),
        evidence_json TEXT,
        lines_json TEXT NOT NULL,
        history_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_finance_claims_org"
        ON "plugin_finance"."claims" (org_id, claim_order)`,
      `CREATE TABLE IF NOT EXISTS "plugin_finance"."payments" (
        payment_id VARCHAR(64) PRIMARY KEY,
        org_id VARCHAR(128) NOT NULL,
        pay_order INTEGER NOT NULL,
        status VARCHAR(32) NOT NULL,
        created_by VARCHAR(160) NOT NULL,
        payee VARCHAR(255) NOT NULL,
        amount BIGINT NOT NULL,
        reference VARCHAR(128),
        paid_date VARCHAR(32),
        reason TEXT,
        allocations_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_finance_payments_org"
        ON "plugin_finance"."payments" (org_id, pay_order)`,
    ],
  },
  {
    id: "0002_finance_multicurrency_and_project",
    statements: [
      `ALTER TABLE "plugin_finance"."funds" ADD COLUMN currency VARCHAR(16) NOT NULL DEFAULT 'CNY'`,
      `ALTER TABLE "plugin_finance"."funds" ADD COLUMN project_id VARCHAR(128)`,
      `ALTER TABLE "plugin_finance"."claims" ADD COLUMN currency VARCHAR(16) NOT NULL DEFAULT 'CNY'`,
      `ALTER TABLE "plugin_finance"."payments" ADD COLUMN currency VARCHAR(16) NOT NULL DEFAULT 'CNY'`,
    ],
  },
  {
    id: "0003_finance_fx_and_receiving",
    statements: [
      `ALTER TABLE "plugin_finance"."claims" ADD COLUMN original_currency VARCHAR(16)`,
      `ALTER TABLE "plugin_finance"."claims" ADD COLUMN original_amount BIGINT`,
      `ALTER TABLE "plugin_finance"."claims" ADD COLUMN exchange_rate DOUBLE PRECISION`,
      `ALTER TABLE "plugin_finance"."claims" ADD COLUMN receiving_json TEXT`,
    ],
  },
];

import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const profiles = sqliteTable("profiles", {
  email: text("email").primaryKey(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  birthDate: text("birth_date").notNull(),
  employer: text("employer").notNull(),
  committee: text("committee").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("profiles_email_idx").on(table.email)]);

export const protocols = sqliteTable("protocols", {
  id: text("id").primaryKey(),
  revision: integer("revision").notNull().default(0),
  lastWriteId: text("last_write_id"),
  ownerEmail: text("owner_email").notNull(),
  sessionDate: text("session_date").notNull(),
  committee: text("committee").notNull(),
  status: text("status").notNull(),
  payload: text("payload").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("protocol_owner_id_idx").on(table.ownerEmail, table.id)]);

export const protocolDeletions = sqliteTable("protocol_deletions", {
  id: text("id").primaryKey(),
  ownerEmail: text("owner_email").notNull(),
  cleanupPending: integer("cleanup_pending").notNull().default(1),
  deletedAt: text("deleted_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const protocolRecoveries = sqliteTable("protocol_recoveries", {
  id: text("id").primaryKey(),
  protocolId: text("protocol_id").notNull(),
  ownerEmail: text("owner_email").notNull(),
  payload: text("payload").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("idx_protocol_recoveries_owner_protocol_created").on(
    table.ownerEmail,
    table.protocolId,
    table.createdAt,
  ),
]);

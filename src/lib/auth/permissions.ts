export type Role =
  | "super_admin" | "owner" | "admin" | "legal_admin" | "finance_admin" | "workspace_manager"
  | "reviewer" | "analyst" | "approver" | "standard" | "read_only";

export const ROLES: { value: Role; label: string }[] = [
  { value: "super_admin", label: "Platform Super Admin" }, { value: "owner", label: "Organization Owner" },
  { value: "admin", label: "Organization Admin" }, { value: "legal_admin", label: "Legal Admin" },
  { value: "finance_admin", label: "Finance Admin" }, { value: "workspace_manager", label: "Workspace Manager" },
  { value: "reviewer", label: "Reviewer" }, { value: "analyst", label: "Analyst" },
  { value: "approver", label: "Approver" }, { value: "standard", label: "Standard User" },
  { value: "read_only", label: "Read-only User" },
];

export const PERMISSIONS = [
  "documents:read", "documents:write", "documents:delete", "documents:share",
  "contracts:review", "findings:manage", "finance:read", "finance:write",
  "knowledge:read", "knowledge:write", "workflows:read", "workflows:manage",
  "tasks:read", "tasks:manage", "approvals:decide", "reports:read", "reports:export",
  "integrations:manage", "team:read", "team:manage", "settings:manage", "audit:read",
  "ai:use", "ai:execute", "entities:read", "entities:write",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const READ: Permission[] = ["documents:read", "finance:read", "knowledge:read", "workflows:read", "tasks:read", "reports:read", "team:read", "entities:read", "ai:use"];
const WORK: Permission[] = [...READ, "documents:write", "contracts:review", "findings:manage", "finance:write", "tasks:manage", "reports:export", "ai:execute", "entities:write", "knowledge:write"];
const ALL: Permission[] = [...PERMISSIONS];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  super_admin: ALL,
  owner: ALL,
  admin: ALL,
  legal_admin: [...WORK, "documents:delete", "documents:share", "workflows:manage", "approvals:decide", "audit:read"],
  finance_admin: [...WORK, "documents:delete", "documents:share", "workflows:manage", "approvals:decide", "audit:read"],
  workspace_manager: [...WORK, "documents:delete", "documents:share", "workflows:manage", "team:manage"],
  reviewer: [...WORK],
  analyst: WORK.filter((p) => p !== "findings:manage"),
  approver: [...READ, "approvals:decide", "reports:export", "findings:manage"],
  standard: [...READ, "documents:write", "tasks:manage", "ai:execute"],
  read_only: READ,
};

export type Override = { role: string; permission: string; granted: boolean };

/** Resolve whether a role holds a permission, applying per-organization overrides. */
export function can(role: Role, permission: Permission, overrides: Override[] = []): boolean {
  if (role === "super_admin" || role === "owner") return true;
  const o = overrides.find((x) => x.role === role && x.permission === permission);
  if (o) return o.granted;
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function isRole(v: string): v is Role { return ROLES.some((r) => r.value === v); }
export const roleLabel = (r: string) => ROLES.find((x) => x.value === r)?.label ?? r;

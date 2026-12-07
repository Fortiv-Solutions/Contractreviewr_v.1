"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError, useGet } from "./api";

export type Me = {
  user: { id: string; name: string; email: string; mfaEnabled: boolean }; needsOnboarding: boolean;
  orgs: { id: string; name: string; industry: string; isDemo: boolean; role: string }[];
  current: { orgId: string; orgName: string; industry: string; role: string; workspaceId: string | null; isDemo: boolean; permissions: string[] } | null;
  workspaces: { id: string; name: string; industry: "real_estate" | "legal" | "finance" }[];
};

export function useMe() {
  const q = useGet<Me>("/auth/me", { staleTime: 30_000 });
  const router = useRouter();
  useEffect(() => { if (q.error instanceof ApiError && q.error.status === 401) router.replace("/login"); }, [q.error, router]);
  const me = q.data?.data;
  const ws = me?.workspaces.find((w) => w.id === me.current?.workspaceId) ?? me?.workspaces[0];
  return {
    ...q, me, workspace: ws, industry: (ws?.industry ?? me?.current?.industry ?? "legal") as "real_estate" | "legal" | "finance",
    can: (p: string) => !!me?.current?.permissions.includes(p),
  };
}

export function useSwitch() {
  const qc = useQueryClient(); const router = useRouter();
  return {
    workspace: async (workspaceId: string) => { await api("/auth/switch-workspace", { json: { workspaceId } }); qc.clear(); router.refresh(); },
    org: async (orgId: string) => { await api("/auth/switch-org", { json: { orgId } }); qc.clear(); location.assign("/"); },
    logout: async () => { await api("/auth/logout", { method: "POST", json: {} }); qc.clear(); router.replace("/login"); },
  };
}

export const INDUSTRY_LABEL = { real_estate: "Real Estate", legal: "Legal", finance: "Banking & Finance" } as const;

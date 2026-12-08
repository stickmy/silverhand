import { AGENT_CAPABILITIES, type AgentCapability } from "@silverhand/shared";
import { t } from "@/lib/i18n";

/**
 * UI-only presentation metadata for the agent capability editor.
 *
 * SINGLE SOURCE OF TRUTH: the set of capability keys is `AGENT_CAPABILITIES`
 * (`@silverhand/shared`). This file ONLY attaches a functional grouping +
 * human labels on top of those keys — it never invents a key or a second
 * ordering. The values submitted to the backend are always the raw registry
 * keys (replace-set of `AgentCapability`).
 *
 * Grouping is by *functional domain the operator understands* (Message /
 * Task / Channel / …), deliberately NOT the backend contract order. If a new
 * bucket is added to `AGENT_CAPABILITIES` without being mapped here,
 * {@link buildCapabilityGroups} surfaces it under a fallback "其他" group so a
 * capability is never silently hidden from the editor.
 */
export interface CapabilityMeta {
  key: AgentCapability;
  label: string;
}

export interface CapabilityGroup {
  /** Stable group id (UI only). */
  id: string;
  label: string;
  items: CapabilityMeta[];
}

/** Functional-domain grouping. Keys MUST be members of `AGENT_CAPABILITIES`. */
const groupDefs = (): { id: string; label: string; keys: AgentCapability[] }[] => [
  {
    id: "message",
    label: t("workspaces.message"),
    keys: ["read_messages", "send_messages"],
  },
  {
    id: "task",
    label: t("workspaces.task"),
    keys: ["read_tasks", "create_tasks", "write_tasks"],
  },
  {
    id: "channel",
    label: t("workspaces.channel"),
    keys: ["create_channels"],
  },
  {
    id: "thread",
    label: t("workspaces.thread"),
    keys: ["create_threads"],
  },
  {
    id: "members",
    label: t("workspaces.members"),
    keys: ["manage_conversation_members"],
  },
  {
    id: "attachments",
    label: t("workspaces.attachments"),
    keys: ["read_attachments", "upload_attachments"],
  },
  {
    id: "schedules",
    label: t("workspaces.schedules"),
    keys: ["manage_schedules"],
  },
];

/** Per-key display labels. */
const capabilityLabels = (): Record<AgentCapability, string> => ({
  read_messages: t("workspaces.readMessages"),
  send_messages: t("workspaces.sendMessages"),
  read_tasks: t("workspaces.readTasks"),
  create_tasks: t("workspaces.createTasks"),
  write_tasks: t("workspaces.updateTasks"),
  read_attachments: t("workspaces.readAttachments"),
  upload_attachments: t("workspaces.uploadAttachments"),
  create_threads: t("workspaces.manageThreads"),
  create_channels: t("workspaces.createChannels"),
  manage_conversation_members: t("workspaces.manageMembers"),
  manage_schedules: t("workspaces.manageSchedules"),
});

function metaFor(key: AgentCapability): CapabilityMeta {
  return { key, label: capabilityLabels()[key] };
}

/**
 * Build the grouped capability list, guaranteeing full coverage of
 * `AGENT_CAPABILITIES`: any registry key not present in `GROUP_DEFS` is
 * appended under a fallback "其他" group so the editor never drops a bucket.
 */
export function buildCapabilityGroups(): CapabilityGroup[] {
  const seen = new Set<AgentCapability>();
  const groups: CapabilityGroup[] = groupDefs().map((def) => {
    const items = def.keys.map((k) => {
      seen.add(k);
      return metaFor(k);
    });
    return { id: def.id, label: def.label, items };
  });

  const uncovered = AGENT_CAPABILITIES.filter((k) => !seen.has(k));
  if (uncovered.length > 0) {
    groups.push({
      id: "other",
      label: t("workspaces.otherGroup"),
      items: uncovered.map((k) => ({
        key: k,
        label: capabilityLabels()[k] ?? k,
      })),
    });
  }
  return groups;
}

/** Total number of capability buckets (for "X/N granted" summaries). */
export const CAPABILITY_COUNT = AGENT_CAPABILITIES.length;

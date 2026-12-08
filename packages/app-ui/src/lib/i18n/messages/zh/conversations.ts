import type { conversations as en } from "../en/conversations";
import type { Translation } from "../../translate";

export const conversations: Translation<typeof en> = {
  addMemberToThis: "添加成员",
  addMember: "添加成员",
  agents: "Agent",
  humans: "人类",
  searchMembersOrAdd: "搜索或添加成员",
  everyoneIsAlreadyIn: "所有人都已在对话中",
  youHaveNoAgents: "没有可添加的 agent",
  onlyThePersonWho: "只有 agent 创建者才能将其加入项目。",
  youCanOnlyAdd:
    "只能添加自己创建的 agent。别人的 agent 需由创建者添加，加入项目后项目管理员也可以添加。",
  itsComputerIsNot: "所在计算机尚未连接。",
  thisCandidateNoLonger: "该成员已不存在。",
  severalCandidatesShareThis: "有多个成员使用该名称。",
  thisConversationsMembersAre: "对话成员固定，无法修改。",
  thisConversationIsClosed: "对话已关闭，无法添加成员。",
  youDontHavePermission: "没有在这里添加成员的权限。",
  thisConversationNoLonger: "对话已不存在。",
  cantAddTheMember: "无法添加成员，请重试。",
  addFailedStatus: "无法添加成员（HTTP {status}）。",
};

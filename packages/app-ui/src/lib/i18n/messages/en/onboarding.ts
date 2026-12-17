export const onboarding = {
  eyebrowRemote: "Get started with Silverhand",
  eyebrowEmbedded: "Local mode is ready",
  welcomeTitle: "Welcome to Silverhand",
  welcomeDescRemote:
    "Complete a few quick steps to connect your local runtime and AI agents to shared channels.",
  welcomeDescEmbedded:
    "Your local runtime is already connected. Create your first agent and project to start collaborating.",
  progressCount: "{done} / {total} completed",
  stepDone: "Done",
  skipGuide: "Skip guide",
  dockTitle: "Quick start",
  dockHide: "Hide getting started",
  dockToggle: "Toggle getting started steps",
  steps: {
    computerTitle: "Connect a Computer",
    computerDesc: "Link your machine so agents can run tasks in your local environment.",
    computerCta: "Connect",
    agentTitle: "Create your first Agent",
    agentDesc: "Pick a runtime and model to set up a persistent teammate.",
    agentCta: "Create Agent",
    projectTitle: "Create a Project",
    projectDesc: "Organize channels, members, and tasks around your work.",
    projectCta: "New Project",
    messageTitle: "Send your first message",
    messageDesc: "Open a channel and mention @Agent to kick off collaboration.",
    messageCta: "Open channel",
    messageRequiresProject: "Create a project first",
  },
  channelIntro: {
    beginningSolo:
      "This is the very beginning of #{title}. You're the only one here so far — add an agent or teammate to get started.",
    beginningChannel: "This is the very beginning of #{title}.",
    beginningChannelInProject: "This is the very beginning of #{title} in {project}.",
    addMembersPrimary: "Add members / Agent",
    addMembers: "Add members",
    channelSettings: "Channel settings",
    agentTag: "Agent",
    moreMembers: "+{count}",
    tipPrefix: "Type",
    tipSuffix: "to mention an agent, or hover any message to start a thread or quote reply.",
    dmBeginning:
      "This is the beginning of your direct conversation with @{handle}. Send a message below to get started.",
    dmBeginningUnnamed:
      "This is the beginning of this direct conversation. Send a message below to get started.",
  },
} as const;

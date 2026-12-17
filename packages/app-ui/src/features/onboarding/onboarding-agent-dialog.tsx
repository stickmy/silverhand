import { useEffect, useState } from "react";
import { CreateAgentDialog } from "@/features/agents/components/create-agent-dialog";
import { subscribeCreateAgentRequest } from "./onboarding-storage";

/** App-level host for opening `CreateAgentDialog` directly from onboarding
 *  steps without navigating the viewer away from the Welcome guide or current
 *  channel. */
export function OnboardingAgentDialog(): JSX.Element {
  const [open, setOpen] = useState(false);

  useEffect(() => subscribeCreateAgentRequest(() => setOpen(true)), []);

  return <CreateAgentDialog open={open} onOpenChange={setOpen} />;
}

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  type MessageAnswerAck,
  type MessageAnswerInput,
  type MessageAnswerWithdrawAck,
} from "@silverhand/shared";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { t } from "@/lib/i18n";
import { invalidateMessageRowInActiveProjections } from "@/features/channels/projection-cache";

type AnswerTarget = { channelId: string; messageId: string };

/**
 * Answer (or re-answer) a message's options. Nothing is written before the
 * server commits: the `message_options_changed` frame and the authoritative
 * re-read below both converge the row, so a failure needs no rollback.
 */
export function useAnswerMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ target, input }: { target: AnswerTarget; input: MessageAnswerInput }) =>
      api<MessageAnswerAck>(apiPaths.messageAnswer(target.messageId), {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: (_, { target }) => invalidateMessageRowInActiveProjections(qc, target),
    onError: () => {
      toast.error(t("messages.couldntAnswer"));
    },
  });
}

/** Withdraw the viewer's own answer; the question becomes unanswered again. */
export function useWithdrawAnswer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (target: AnswerTarget) =>
      api<MessageAnswerWithdrawAck>(apiPaths.messageAnswer(target.messageId), {
        method: "DELETE",
      }),
    onSuccess: (_, target) => invalidateMessageRowInActiveProjections(qc, target),
    onError: () => {
      toast.error(t("messages.couldntWithdrawAnswer"));
    },
  });
}

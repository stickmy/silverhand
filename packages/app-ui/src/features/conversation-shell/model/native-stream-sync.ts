import type {
  MessageStreamCapability,
  MessageStreamChrome,
  MessageStreamLayout,
  StreamRowSnapshot,
  StreamScrollCommand,
} from "@silverhand/client";
import { diffStreamRows } from "./native-message-stream-projector";

interface Content {
  chrome: MessageStreamChrome;
  rows: StreamRowSnapshot[];
}

export function createStreamSync(key: string, stream: MessageStreamCapability) {
  let base = 0;
  let order: string[] = [];
  let versions = new Map<string, string>();
  let chromeSignature = "";
  let committed: Content | undefined;
  let latest: Content | undefined;
  let scroll: StreamScrollCommand | undefined;
  let layout: MessageStreamLayout | undefined;
  let retryDelay = 250;
  let running = false;
  let disposed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  let layoutRetry: ReturnType<typeof setTimeout> | undefined;
  async function sendLayout(state: MessageStreamLayout) {
    clearTimeout(layoutRetry);
    try {
      const ack = await stream.layout(state);
      if (
        !disposed &&
        !running &&
        ack &&
        typeof ack.revision === "number" &&
        base > 0 &&
        ack.revision !== base
      ) {
        resetBaseline();
        latest ??= committed;
        void flush();
      }
    } catch {
      if (!disposed && state === layout) {
        layoutRetry = setTimeout(() => void sendLayout(state), 1000);
      }
    }
  }

  function resetBaseline() {
    base = 0;
    order = [];
    versions = new Map();
    chromeSignature = "";
  }

  async function flush() {
    if (running || disposed || retry !== undefined) {
      return;
    }
    running = true;
    try {
      while (latest && !disposed) {
        const current = latest;
        const command = scroll;
        latest = undefined;
        scroll = undefined;
        const diff = diffStreamRows(order, versions, current.rows);
        const signature = JSON.stringify(current.chrome);
        const chromeChanged = signature !== chromeSignature;
        if (base && !diff.hasChanges && !chromeChanged && !command) {
          continue;
        }

        const revision = base + 1;
        try {
          const upserts = base === 0 ? current.rows : diff.upserts;
          const ack = await stream.sync({
            key,
            base,
            revision,
            chrome: !base || chromeChanged ? current.chrome : undefined,
            order: !base || diff.orderChanged ? diff.order : undefined,
            upserts: upserts.length ? upserts : undefined,
            removes: diff.removes.length ? diff.removes : undefined,
            scroll: command,
          });
          if ("resync" in ack && base !== 0) {
            // Native lost the acknowledged baseline (e.g. the stream view was
            // recreated). That is not a failure: re-send a full snapshot now.
            resetBaseline();
            latest ??= current;
            scroll ??= command;
            if (layout) {
              void sendLayout(layout);
            }
            continue;
          }
          if (!("revision" in ack) || ack.revision !== revision) {
            // A rejected snapshot means native cannot take the stream at all
            // right now (no host yet): back off instead of spinning.
            throw new Error("Native stream rejected a snapshot");
          }
        } catch {
          if (!disposed) {
            resetBaseline();
            latest ??= current;
            scroll ??= command;
            retry = setTimeout(() => {
              retry = undefined;
              if (layout) {
                void sendLayout(layout);
              }
              void flush();
            }, retryDelay);
            retryDelay = Math.min(4000, retryDelay * 2);
          }
          break;
        }
        retryDelay = 250;
        base = revision;
        order = diff.order;
        versions = new Map(current.rows.map((row) => [row.id, row.v ?? ""]));
        chromeSignature = signature;
      }
    } finally {
      running = false;
    }
  }

  return {
    setLayout(state: MessageStreamLayout) {
      layout = state;
      void sendLayout(state);
    },
    update(content: Content, command?: StreamScrollCommand) {
      committed = content;
      latest = content;
      if (command) {
        scroll = command;
      }
      void flush();
    },
    dispose() {
      disposed = true;
      clearTimeout(layoutRetry);
      clearTimeout(retry);
      void stream.remove(key);
    },
  };
}

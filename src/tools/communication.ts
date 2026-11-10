import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Sa2ChatClient } from "../api/sa2-chat-client.js";

const contentRequiredMessage = "Message content must be a non-empty string.";
const invalidMessageIdMessage =
  "clientMessageId must contain 8-64 letters, digits, underscores or hyphens.";
const invalidTargetMessage =
  "Invalid target or route purpose. Select a target returned by sa2_list_communication_targets.";

const contentSchema = z
  .string({
    required_error: contentRequiredMessage,
    invalid_type_error: contentRequiredMessage
  })
  .min(1, contentRequiredMessage)
  .refine(value => [...value].length <= 2000, "Maximum 2000 Unicode code points.");

const messageIdSchema = z
  .string({
    required_error: invalidMessageIdMessage,
    invalid_type_error: invalidMessageIdMessage
  })
  .regex(/^[A-Za-z0-9_-]{8,64}$/, invalidMessageIdMessage)
  .describe("Stable idempotency key, e.g. a UUID. Use the same key and payload when retrying.");

export const communicationTargetSchema = z
  .object(
    {
      type: z.enum(["USER", "GROUP"], {
        errorMap: () => ({ message: invalidTargetMessage })
      }),
      id: z
        .number({
          required_error: invalidTargetMessage,
          invalid_type_error: invalidTargetMessage
        })
        .int(invalidTargetMessage)
        .positive(invalidTargetMessage)
        .max(Number.MAX_SAFE_INTEGER, invalidTargetMessage)
    },
    { invalid_type_error: invalidTargetMessage }
  )
  .strict(invalidTargetMessage);

function toolResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }]
  };
}

export function registerCommunicationTools(server: McpServer, client: Sa2ChatClient): void {
  server.tool(
    "sa2_list_communication_targets",
    "List this Agent account's currently allowed users, groups, and default " +
      "notification/approval/assistance routes. Configuration is managed by an " +
      "administrator; group membership and mute rules still apply.",
    {},
    async () => toolResult(await client.call("targets"))
  );

  server.tool(
    "sa2_chat_send_message",
    "Send a text message as the authenticated Agent to an allowed USER or GROUP. " +
      "Omit target to use the default route for purpose (notification by default). " +
      "This sends a message only: it does not create or approve an approval request. " +
      "Reuse clientMessageId for retries of the same message.",
    {
      content: contentSchema,
      clientMessageId: messageIdSchema,
      target: communicationTargetSchema.optional(),
      purpose: z
        .enum(["notification", "approval", "assistance"], {
          errorMap: () => ({ message: invalidTargetMessage })
        })
        .optional()
    },
    async args => toolResult(await client.call("messages", args))
  );
}

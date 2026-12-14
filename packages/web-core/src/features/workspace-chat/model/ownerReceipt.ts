// The receipt is transport metadata. Keep it out of display and edit drafts.
export function stripOwnerReceipt(message: string) {
  return message.replace(
    /\n\n<!-- owner-turn session_id=[0-9a-f-]{36} turn_id=[0-9a-f-]{36} -->$/,
    ''
  );
}

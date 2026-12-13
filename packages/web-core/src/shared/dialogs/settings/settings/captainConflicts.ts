const patterns = {
  routing:
    /executor tiering|tầng ux\/ui|tier:\s*(?:design|strong)|execution agent\s*:/i,
  economy: /tầng rẻ|tier:\s*fast|claude_?code.{0,35}\bfast\b/i,
  escalate:
    /(?:mở|tạo)(?: lại)? workspace mới|(?:open|create) (?:a )?new workspace|fail & escalation/i,
  run_log: /run log\s*:/i,
  tag: /(?:đúng|exactly) (?:1|one) tag/i,
  notes: /mockup-notes\.md/i,
};

export function captainConflicts(text: string) {
  return (Object.keys(patterns) as (keyof typeof patterns)[]).filter((key) =>
    patterns[key].test(text)
  );
}

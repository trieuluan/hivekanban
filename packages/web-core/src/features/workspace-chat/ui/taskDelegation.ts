// Only direct, single-line submissions can express Owner intent. The server
// matches the complete instruction and resolves the card inside the project.
export function taskMessage(text: string) {
  return /^[a-z0-9]+-[0-9]+ [^\r\n]+$/i.test(text.trim());
}

export async function delegateTask(id: string, text: string) {
  const response = await fetch(
    `/api/sessions/${encodeURIComponent(id)}/remediation/delegate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(text),
    }
  );
  const result = await response.json();
  if (!response.ok || !result.success)
    throw new Error(result.message ?? 'Không thể xác minh phạm vi công việc');
  return result.data as { goal: string } | null;
}

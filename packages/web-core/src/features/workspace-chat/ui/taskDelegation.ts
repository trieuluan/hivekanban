// A receipt is inert until the backend sees this exact prompt running in the
// same Captain session. Plain chat still works when the service is offline.
export async function ownerPrompt(session: string, prompt: string) {
  try {
    const response = await fetch(
      `/api/sessions/${encodeURIComponent(session)}/remediation/owner-turn`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(prompt),
        signal: AbortSignal.timeout(3000),
      }
    );
    if (response.ok) {
      const result = await response.json();
      if (result.success && typeof result.data?.marker === 'string')
        return prompt.trim() + result.data.marker;
    }
  } catch {
    // No receipt means no delegation.
  }
  return prompt;
}

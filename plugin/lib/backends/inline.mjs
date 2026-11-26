export const asText = (input) => (typeof input === 'string' ? input : JSON.stringify(input));

export function buildPrompt({ point, input, spec, hint }) {
  const lines = [`[cx decide ${point}] Pick exactly one label for the input.`];
  for (const [label, criteria] of Object.entries(spec.labels)) lines.push(`- ${label}: ${criteria}`);
  if (hint) lines.push(`Earlier answers (${hint.backend}, unsettled): ${JSON.stringify(hint.answers)}`);
  lines.push(`Input: ${asText(input)}`);
  return lines.join('\n');
}

export async function ask(args) {
  return { pending: true, prompt: buildPrompt(args) };
}

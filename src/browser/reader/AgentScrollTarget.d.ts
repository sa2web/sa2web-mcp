export function agentScrollTarget(
  doc: Document,
  scope: Element | undefined,
  x: number,
  y: number,
  excluded: (element: Element) => boolean
): Element;

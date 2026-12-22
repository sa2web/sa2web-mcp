export function agentPointerTarget(element: Element, excluded: (element: Element) => boolean): Element | undefined;
export function agentPointerPosition(element: Element, excluded: (element: Element) => boolean):
  { target: Element; x: number; y: number } | undefined;

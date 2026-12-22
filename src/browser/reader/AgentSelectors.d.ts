export function resolveAgentSelector(
  root: Element,
  value: string,
  excluded: (element: Element) => boolean
): { elements: Set<Element>; limited: boolean };

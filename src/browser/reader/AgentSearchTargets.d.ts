export function isSingleFieldEnterForm(field: Element): boolean;
export function isAssociatedSearchSubmit(field: Element, submit: Element): boolean;
export function relatedQueryGroup(
  field: Element,
  excluded: (element: Element) => boolean
): { fields: Element[]; actions: Element[] } | null;

export type AccessRules = Record<string, number>;

// Keep the order aligned with inventory.Rights. A missing rule in a non-empty
// map is a denial, while an empty map is a legacy link with public read access.
export const sharePermissions = ["view", "create", "modify", "remove"] as const;
export const grantsView = (mask: number | undefined) => !!((mask ?? 0) & 1);
export const permissionsForMask = (mask: number) => sharePermissions.filter((_, i) => mask & (1 << i));

export function accessRules(value?: AccessRules): AccessRules {
  return value && Object.keys(value).length ? value : { guest: 1, everyone: 1 };
}

export function shareAudience(value?: AccessRules) {
  const rules = accessRules(value);
  const guests = grantsView(rules.guest);
  const members = grantsView(rules.everyone);
  if (guests && members) return "allowBoth";
  if (guests) return "allowGuests";
  if (members) return "allowMembers";
  return Object.values(rules).some(grantsView) ? "allowSelected" : "ownerOnly";
}

export function restrictToRecipients(value?: AccessRules): AccessRules {
  const rules = { ...accessRules(value) };
  // Keep explicit denials and never add keys to a full, 100-rule share.
  if ("guest" in rules) rules.guest = 0;
  if ("everyone" in rules) rules.everyone = 0;
  return rules;
}

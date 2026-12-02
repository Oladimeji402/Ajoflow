/** Cooperatives is gated behind a flag until the migration is applied and reviewed. */
export function cooperativesEnabled(): boolean {
  return process.env.NEXT_PUBLIC_COOPERATIVES_PREVIEW === "true";
}

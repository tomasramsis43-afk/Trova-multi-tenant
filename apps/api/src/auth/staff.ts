/**
 * Employee accounts without an email: company code + username. They are stored as an address on
 * a reserved domain (RFC 2606) that can never receive mail or collide with a real one.
 */
export const STAFF_DOMAIN = '.staff.invalid';

export const staffEmail = (code: string, username: string) => `${username}@${code}${STAFF_DOMAIN}`;

/** Any reserved `.invalid` address: nobody may type one, and nothing is mailed to it. */
export const isReservedEmail = (email: string) => email.toLowerCase().endsWith('.invalid');

/** What a person sees for an account: `username@code` for staff, the address otherwise. */
export const loginName = (email: string) =>
  email.endsWith(STAFF_DOMAIN) ? email.slice(0, -STAFF_DOMAIN.length) : email;

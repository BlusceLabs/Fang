/**
 * Application-wide brand constants.
 *
 * Only values that are true for Fang belong here. The upstream site config
 * this mirrors also carries social handles, star counts and marketing stats;
 * those are left out on purpose rather than copied - they would be guesses for
 * Fang, and the upstream numbers are not Fang's.
 */

export const brand = {
  baseUrl: 'https://fang.ai',

  github: {
    repoUrl: 'https://github.com/BlusceLabs/Fang',
  },
} as const

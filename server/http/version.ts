let version = 'dev';

/**
 * Identifies the web app build that is being served ('dev' without a build). Open pages compare
 * it with the value they were loaded with, to know they are out of date.
 */
export const getClientVersion = (): string => version;

export function setClientVersion(value: string): void {
  version = value;
}

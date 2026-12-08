/** Expected, user-facing failures carry a stable code. */
export class GiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: string[] = [],
  ) {
    super(message);
    this.name = 'GiError';
  }
}

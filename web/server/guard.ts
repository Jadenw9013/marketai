import { notFound } from 'next/navigation';
import { GiError } from '../../src/domain/errors.js';

/** Assessments outside the caller's workspace read as missing: render the 404 page. */
export async function orNotFound<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof GiError && err.code === 'NOT_FOUND') notFound();
    throw err;
  }
}

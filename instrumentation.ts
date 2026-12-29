/** Audiobook jobs that were interrupted by a restart continue without anyone opening the page. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { kickBookWorker } = await import('./app/lib/books/worker');
  kickBookWorker();
}

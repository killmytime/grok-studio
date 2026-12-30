import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import AudiobookView from '@/app/components/AudiobookView';
import { audiobookEnabled } from '@/app/lib/books/enabled';

export const metadata: Metadata = {
  title: '有声书 · Grok Studio',
};

export default async function AudiobookPage() {
  await connection();
  if (!audiobookEnabled()) notFound();
  return <AudiobookView />;
}

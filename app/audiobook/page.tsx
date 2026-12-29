import type { Metadata } from 'next';
import AudiobookView from '@/app/components/AudiobookView';

export const metadata: Metadata = {
  title: '有声书 · Grok Studio',
};

export default function AudiobookPage() {
  return <AudiobookView />;
}

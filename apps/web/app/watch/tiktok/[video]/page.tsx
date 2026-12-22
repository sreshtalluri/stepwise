import { notFound } from "next/navigation";
import EmbedPractice from "../../../../components/EmbedPractice";
import { isTikTokPost } from "../../../../lib/clipLink";

export const metadata = { robots: { index: false, follow: false }, title: "Practice with TikTok · Stepwise" };

export default async function WatchTikTok({ params }: { params: Promise<{ video: string }> }) {
  const { video } = await params;
  if (!isTikTokPost(video)) notFound();
  return <EmbedPractice key={video} id={video} provider="TikTok"/>;
}

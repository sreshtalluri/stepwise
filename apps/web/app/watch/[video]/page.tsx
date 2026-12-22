import { notFound } from "next/navigation";
import EmbedPractice from "../../../components/EmbedPractice";

export const metadata = { robots: { index: false, follow: false }, title: "Practice with YouTube · Stepwise" };

export default async function WatchPage({ params }: { params: Promise<{ video: string }> }) {
  const { video } = await params;
  if (!/^[a-zA-Z0-9_-]{11}$/.test(video)) notFound();
  return <EmbedPractice key={video} provider="YouTube" id={video}/>;
}

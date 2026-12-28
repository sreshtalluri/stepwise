import type { Metadata } from "next";
import LessonLoader from "../../../components/LessonLoader";
import { LESSONS, SAMPLE_ID } from "../../../lib/lessons";

type Props = { params: Promise<{ lesson: string }> };

// Chat crawlers can cache previews indefinitely. Never fetch a job, copy
// its source credits, or expose an uploaded thumbnail to generate a card.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { lesson } = await params;
  const sample = lesson === SAMPLE_ID;
  const title = sample ? "Side to side · A Stepwise dance lesson" : "Learn this dance on Stepwise";
  const description = sample ?
    "Try 24 counts at 100 BPM. Mirror the dancer, slow down a step or follow from behind in 3D." :
    "Open the shared lesson, slow down the moves and loop a few beats at a time. No account needed.";
  const images = [{
    url: sample ? "/share/side-to-side.jpg" : "/share/lesson.png",
    width: 1200, height: 630, type: sample ? "image/jpeg" : "image/png",
    alt: sample ? "Stepwise’s Side to side lesson with an animated dance teacher and eight counts." :
      "Let’s learn this dance. A Stepwise dancer moves through three poses beside eight counts.",
  }];
  return {
    title, description,
    openGraph: { title, description, siteName: "Stepwise", type: "website", images,
      url: "/lesson/" + encodeURIComponent(lesson) },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

// Prerenders the fixture shells. Any other id is a job_id, rendered on demand;
// the document itself is always fetched in the browser (components/LessonLoader).
export function generateStaticParams() {
  return Object.keys(LESSONS).map((lesson) => ({ lesson }));
}

export default async function LessonPage({ params }: Props) {
  const { lesson } = await params;
  return <LessonLoader lessonId={lesson} />;
}

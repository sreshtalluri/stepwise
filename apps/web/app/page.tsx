import Link from "next/link";
import { Box, Library, Repeat2, UsersRound } from "lucide-react";
import { Lockup } from "../components/brand/Mark";
import ImportDesk from "../components/front/ImportDesk";
import Sample from "../components/front/Sample";
import { SAMPLE_ID } from "../lib/lessons";
import { marketing as copy, upload } from "../lib/copy";
import "./home.css";

export default function HomePage() {
  return (
    <main className="fd home">
      <nav className="fd-nav" aria-label="Main">
        <Lockup/>
        <div className="fd-nav-r">
          <Link className="home-example-link" href={"/lesson/"+SAMPLE_ID} prefetch={false}>Try a lesson</Link>
          <Link className="home-library" href="/lessons"><Library size={18}/>{copy.nav.myLessons}</Link>
        </div>
      </nav>
      <div className="home-hero">
        <section className="home-start">
          <h1>{copy.hero.headlineLead} <span>{copy.hero.headlineAccent}
            <svg viewBox="0 0 420 20" fill="none" preserveAspectRatio="none" aria-hidden="true">
              <path d="M5 13 Q153 -1 335 6 Q390 8 414 15 Q378 12 351 12 Q209 7 8 18 Q0 18 5 13Z" fill="currentColor"/>
            </svg>
          </span></h1>
          <p>{copy.hero.lede}</p>
          <ImportDesk compact/>
        </section>
        <Sample/>
      </div>
      <section className="home-guide">
        <h2>Inside a full lesson</h2>
        <div className="home-features">
          <article><UsersRound/><h3>Pick your part</h3><p>{copy.group}</p></article>
          <article><Repeat2/><h3>Learn a few beats</h3><p>{copy.loop}</p></article>
          <article><Box/><h3>{copy.demo.heading}</h3><p>{copy.demo.body}</p></article>
        </div>
        <details>
          <summary>Which videos work best?</summary>
          <p>{copy.tips}</p>
          <p>{upload.rights} {upload.link.rights}</p>
        </details>
        <details>
          <summary>What can I try without an invite?</summary>
          <p>{process.env.NEXT_PUBLIC_STUDIO_PREVIEW === "1" ? copy.preview : copy.invite}</p>
          <p>Open <Link href={"/lesson/"+SAMPLE_ID}>Side to side</Link> for an original animated lesson with the full set of 3D views.</p>
        </details>
        <details>
          <summary>Where does my lesson go?</summary>
          <p>{copy.storage} <Link href="/privacy">Privacy and removal</Link></p>
        </details>
      </section>
    </main>
  );
}

import Link from "next/link";
import { Lockup } from "../../components/brand/Mark";
import ImportDesk from "../../components/front/ImportDesk";

export default function UploadPage() {
  return <main className="fd im-page">
    <nav className="fd-nav">
      <Lockup/>
      <div className="fd-nav-r"><Link href="/lessons">My lessons</Link></div>
    </nav>
    <section>
      <h1>Start a lesson</h1>
      <p>Choose a video with music, or add a song of your own.</p>
      <ImportDesk/>
      <p className="im-guidance">For the clearest steps, keep the dancers in frame and use a continuous shot. Cloud lessons support up to six different 3D routines.</p>
    </section>
  </main>;
}

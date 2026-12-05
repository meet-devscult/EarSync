import site from "../site.config.json";

/** "Download for Mac" card shown on the website (not inside the app itself). */
export function DesktopAppCard() {
  return (
    <section className="card stack app-card">
      <div className="row">
        {/* eslint-disable-next-line @next/next/no-img-element -- static export, tiny local asset */}
        <img src="/icon.png" alt="" width={48} height={48} className="app-card-icon" />
        <div className="stack" style={{ gap: 2 }}>
          <h2 style={{ margin: 0 }}>EarSync for Mac</h2>
          <p className="muted small">macOS 14.2 or later · Apple Silicon and Intel</p>
        </div>
      </div>
      <p>
        Stream <b>everything your Mac plays</b> (Safari, Spotify, any app) to the iPhones. No Chrome tab picker, and it
        works whatever browser you use.
      </p>
      <div className="row">
        <a className="btn primary" href={site.macDownloadUrl}>
          Download for Mac
        </a>
        <a className="muted small" href={site.releasesUrl} target="_blank" rel="noreferrer">
          All versions
        </a>
      </div>
      <p className="muted small">
        The app isn&apos;t notarized by Apple yet. If macOS says it can&apos;t be opened, go to{" "}
        <b>System Settings → Privacy &amp; Security</b> and click <b>Open Anyway</b> (only needed once). The first time
        you share, allow EarSync to record system audio.
      </p>
    </section>
  );
}

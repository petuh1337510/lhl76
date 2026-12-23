import { PublicSiteHeader } from "@/components/public-site-header";
import styles from "./public-page-skeleton.module.css";

const layouts = {
  team: { main: "teamPublic teamProfile", hero: "teamProfileHead", body: "teamProfileWrap" },
  competition: { main: "publicChamp", hero: "champHero", body: "champContent" },
  match: { main: "matchPublic", hero: "matchHero", body: "matchContent matchContentSingle" },
  player: { main: "playerPublic", hero: "playerHero", body: "playerContent" },
};

export function PublicPageSkeleton({ page }: { page: keyof typeof layouts }) {
  const isTeam = page === "team";
  const isPlayer = page === "player";
  const layout = layouts[page];

  return (
    <main className={layout.main}>
      <PublicSiteHeader />
      <div role="status" aria-label="Загрузка страницы" aria-busy="true" className={styles.page}>
        <section className={layout.hero} aria-hidden="true">
          <div className={`${styles.hero} ${isTeam ? styles.teamHero : ""}`}>
            {(isTeam || isPlayer) && <span className={isPlayer ? styles.portrait : styles.crest} />}
            <span className={styles.title} />
            <span className={styles.subtitle} />
          </div>
        </section>
        <div className={layout.body} aria-hidden="true">
          {!isPlayer && <div className={styles.tabs}>
            {Array.from({ length: isTeam ? 4 : 3 }, (_, index) => <span key={index} />)}
          </div>}
          {isTeam ? (
            <div className={`rosterCards ${styles.roster}`}>
              {Array.from({ length: 6 }, (_, index) => (
                <div className="rosterCard" key={index}>
                  <div className="rosterCardPhoto">
                    <span className={styles.portrait} />
                    <span className={styles.number} />
                  </div>
                  <div className={`rosterCardMain ${styles.lines}`}>
                    <span /><span /><span /><span />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className={styles.rows}>
              {Array.from({ length: 6 }, (_, index) => <span key={index} />)}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

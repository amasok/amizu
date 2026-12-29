import { ComparePage } from './compare-page.tsx';
import { MaterialsPage } from './materials.tsx';
import { ConnectAgent } from './connect-agent.tsx';
import { FixPage } from './fix-page.tsx';
import { Header, Link } from './parts.tsx';
import { usePath } from './path.ts';
import { MarkPhoto } from './mark-photo.tsx';
import { PhotoViewer } from './photo-viewer.tsx';
import { Settings, SettingsPasskey } from './settings.tsx';
import { SignInGate } from './sign-in-gate.tsx';
import { Versions } from './versions.tsx';
import { WorkDetail } from './work-detail.tsx';
import { EditWork, NewWork } from './work-form.tsx';
import { WorkList } from './work-list.tsx';
import { loadPrint, WithModule } from './with-module.tsx';

const NEW = /^\/works\/new(\/details)?$/;
const WORK = /^\/works\/([0-9a-f-]+)(?:\/(edit)(\/details)?|\/photos\/([0-9a-f-]+)(\/marks)?)?$/;
/** 作品の編み図。`versions/<番号>` は、その版だけを見る。直してほしい所 (`fix`) は、版を取り違えないように、いつも番号を付ける */
const PATTERN =
  /^\/works\/([0-9a-f-]+)\/(?:(pattern)|(versions)|(?:versions\/([1-9][0-9]{0,5})(?:\/(3d|compare|fix|materials|print))?)|(3d|compare|materials|print))$/;

export const App = () => (
  <SignInGate>
    <Page />
  </SignInGate>
);

function Page() {
  const path = usePath();
  if (path === '/') return <WorkList />;
  if (path === '/settings') return <Settings />;
  if (path === '/settings/passkey') return <SettingsPasskey />;
  if (path === '/settings/agent') return <ConnectAgent />;
  // 「くわしく」へ移っても、同じ部品のままにして、入力を保つ
  const create = NEW.exec(path);
  if (create) return <NewWork details={create[1] !== undefined} />;
  const [, id, edit, details, photoId, marks] = WORK.exec(path) ?? [];
  if (id !== undefined) {
    if (edit) return <EditWork key={id} id={id} details={details !== undefined} />;
    if (photoId && marks) return <MarkPhoto key={path} workId={id} photoId={photoId} />;
    if (photoId) return <PhotoViewer key={id} workId={id} photoId={photoId} />;
    return <WorkDetail key={id} id={id} tab="work" />;
  }
  const [, workId, , versions, number, itsPage, latestPage] = PATTERN.exec(path) ?? [];
  if (workId !== undefined) {
    const shown = number === undefined ? undefined : Number(number);
    if (versions) return <Versions key={workId} id={workId} />;
    const page = itsPage ?? latestPage;
    if (page === 'materials') return <MaterialsPage key={path} id={workId} number={shown} />;
    if (page === 'print') {
      return (
        <WithModule load={loadPrint} page={{ title: '印刷', back: `/works/${workId}/pattern` }}>
          {({ PrintPage }) => <PrintPage key={path} id={workId} number={shown} />}
        </WithModule>
      );
    }
    if (page === 'fix' && shown !== undefined) {
      return <FixPage key={path} id={workId} number={shown} />;
    }
    if (page === 'compare') return <ComparePage key={path} id={workId} number={shown} />;
    return (
      <WorkDetail
        key={workId}
        id={workId}
        tab={page === '3d' ? 'solid' : 'pattern'}
        number={shown}
      />
    );
  }
  return (
    <>
      <Header title="ページが見つかりません" back="/" />
      <main>
        <Link to="/">一覧へ</Link>
      </main>
    </>
  );
}

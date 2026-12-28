import { ConnectAgent } from './connect-agent.tsx';
import { Header, Link } from './parts.tsx';
import { usePath } from './path.ts';
import { PhotoViewer } from './photo-viewer.tsx';
import { Settings, SettingsPasskey } from './settings.tsx';
import { SignInGate } from './sign-in-gate.tsx';
import { WorkDetail } from './work-detail.tsx';
import { EditWork, NewWork } from './work-form.tsx';
import { WorkList } from './work-list.tsx';

const NEW = /^\/works\/new(\/details)?$/;
const WORK = /^\/works\/([0-9a-f-]+)(?:\/(edit)(\/details)?|\/photos\/([0-9a-f-]+))?$/;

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
  const [, id, edit, details, photoId] = WORK.exec(path) ?? [];
  if (id !== undefined) {
    if (edit) return <EditWork key={id} id={id} details={details !== undefined} />;
    if (photoId) return <PhotoViewer key={id} workId={id} photoId={photoId} />;
    return <WorkDetail key={id} id={id} />;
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

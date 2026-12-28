import { Header, Link } from './parts.tsx';
import { usePath } from './path.ts';
import { WorkDetail } from './work-detail.tsx';
import { EditWork, NewWork } from './work-form.tsx';
import { WorkList } from './work-list.tsx';

export function App() {
  const path = usePath();
  if (path === '/') return <WorkList />;
  if (path === '/works/new') return <NewWork />;
  const [, id, edit] = /^\/works\/([0-9a-f-]+)(\/edit)?$/.exec(path) ?? [];
  if (id !== undefined) {
    return edit ? <EditWork key={id} id={id} /> : <WorkDetail key={id} id={id} />;
  }
  return (
    <>
      <Header title="ページが見つかりません" />
      <main>
        <Link to="/">一覧へ</Link>
      </main>
    </>
  );
}

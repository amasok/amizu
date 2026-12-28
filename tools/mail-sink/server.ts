// 手元の開発と画面のテストで、メールの代わりに受け取る。外には送らず、メモリにだけ置く。
// Worker がここに渡すのは、手元の設定で localhost を開いたときだけ (apps/worker/src/auth/mailer.ts)。
//
//   GET /emails?to=<アドレス>   届いたメールを、古い順に返す: [{ to: [...], subject, text }]
import { createServer } from 'node:http';

const HOST = '127.0.0.1';
const PORT = 8792;
const MAX_EMAILS = 200;

interface Email {
  to: string[];
  subject: string;
  text: string;
}

const emails: Email[] = [];
const show = (address: string) => {
  process.stdout.write(`${address}\n`);
};

createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://${HOST}`);
  if (url.pathname !== '/emails') {
    response.writeHead(404).end();
  } else if (request.method === 'POST') {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      emails.push(JSON.parse(Buffer.concat(chunks).toString()) as Email);
      if (emails.length > MAX_EMAILS) emails.shift();
      show(`届きました: http://${HOST}:${String(PORT)}/emails`);
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"id":"local"}');
    });
  } else {
    const to = url.searchParams.get('to');
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(
      JSON.stringify(
        emails.filter((email) => to === null || email.to.includes(to)),
        null,
        2,
      ),
    );
  }
}).listen(PORT, HOST, () => {
  show(`メールの受け皿: http://${HOST}:${String(PORT)}/emails`);
});

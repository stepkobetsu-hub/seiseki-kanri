import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../entry_import.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

test('entry OCR uses the portal session, preserves both files on 401, and retries after STEP login', async () => {
  const calls = [];
  const elements = new Map();
  const scope = vm.createContext({
    localStorage: { getItem: key => key === 'stepStaffAppAuth'
      ? '{"permissionLevel":"3","systemPortalSessionToken":"portal-token","gradeSessionToken":"grade-token"}'
      : 'admin-token' },
    document: { getElementById(id) {
      if (!elements.has(id)) elements.set(id, { classList: { toggle() {} }, scrollIntoView() {} });
      return elements.get(id);
    } },
    FileReader: class {
      readAsDataURL() { this.result = 'data:;base64,dGVzdA=='; this.onload(); }
    },
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (calls.length === 1) return { status: 401 };
      if (calls.length === 2) return { json: async () => ({
        success: true, passwordRequired: true, permissionLevel: '4', systemPortalSessionToken: 'fresh-token',
      }) };
      const result = calls.length === 3 ? {
        studentId: '999999', studentName: '架空テスト',
        family: [{ relation: '父', job: '会社員' }, { relation: '母', job: 'パート' }],
        entryInfo: { familyRequest: '' }, notes: '表面由来の誤分類',
      } : {
        notes: '教室での架空メモ', family: [{ relation: '父', job: 'パート' }],
        entryInfo: { familyRequest: '裏面由来の誤分類' }, scores: [{ grade: '1年', term: '1' }],
      };
      return { status: 200, ok: true, json: async () => ({
        content: [{ text: JSON.stringify(result) }],
      }) };
    },
  });
  vm.runInContext(script, scope);
  vm.runInContext(`
    sideFiles.front = {name:'front.jpg',type:'image/jpeg'};
    sideFiles.back = {name:'back.pdf',type:''};
    makeGroupFromSides();
  `, scope);
  await vm.runInContext('startRead()', scope);
  assert.match(elements.get('msg').textContent, /再度ログイン/);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer portal-token');

  const password = { value: 'test-only' };
  scope.form = { querySelector: () => ({}), elements: { code: { value: 'test' }, password } };
  await vm.runInContext('loginOcr(form)', scope);
  assert.equal(password.value, '');
  assert.equal(JSON.parse(calls[1].options.body).action, 'staffLogin');
  await vm.runInContext('startRead()', scope);
  assert.equal(calls[2].options.headers.Authorization, 'Bearer fresh-token');
  const [front, back] = calls.slice(2).map(call => JSON.parse(call.options.body).messages[0].content);
  assert.equal(front.length, 2);
  assert.equal(back.length, 2);
  assert.match(front[0].text, /横罫線で1行を確定/);
  assert.match(front[0].text, /枠内に記入がなければ必ず空文字/);
  assert.match(back[0].text, /教室使用欄/);
  assert.equal(front[1].source.media_type, 'image/jpeg');
  assert.equal(back[1].source.media_type, 'application/pdf');
  assert.match(elements.get('msg').textContent, /読み取りが終わりました/);
  assert.match(elements.get('tbody').innerHTML || '', /架空テスト/);
  assert.match(elements.get('tbody').innerHTML, /父 ／ 会社員<br>母 ／ パート/);
  assert.match(elements.get('tbody').innerHTML, /ご家庭からのご要望<\/b> （空欄）/);
  const [result] = JSON.parse(elements.get('jsonBox').value);
  assert.equal(result.notes, '教室での架空メモ');
  assert.equal(result.entryInfo.familyRequest, '');
  assert.deepEqual(result.scores, []);
});

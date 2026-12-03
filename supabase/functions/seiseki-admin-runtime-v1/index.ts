import {uploadMeetingFile,resolveMeetingFiles,openMeetingFile} from './meeting-files.mjs';
import {entryGradeRows,missingEntryRows} from './entry-grade-import.ts';
import {cleanEntryEdit,mergeEntryEdit} from './entry-info-edit.ts';
import { CORS_HEADERS, preflightResponse } from './storage.ts';
import {checkPermissionBridge} from './permission-bridge.ts';
import { studentIndexRowFromDirectoryDetail, summarizeStudentIndexSync } from './student-enrollment-sync.mjs';

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

type JsonObject = Record<string, unknown>;

const ADMIN_ACTIONS = new Set([
  'getStudents', 'getStudentList', 'getAllScores', 'getStudentScores', 'getStudentGradeProfile',
  'saveScore', 'deleteScore', 'getAllReports', 'getReports', 'saveReport',
  'deleteReport', 'getAllWishes', 'getWish', 'saveWish', 'saveWishResult',
  'getSchools', 'addSchool', 'updateSchool', 'deleteSchool',
  'getMeetingBootstrap', 'getMeetingMemos', 'saveMeetingMemo', 'deleteMeetingMemo', 'saveMeetingAttachment', 'getMeetingAttachment',
  'getStaffMembers', 'addStaffMember', 'deleteStaffMember',
  'reconcileLegacy', 'persistAdminSession', 'logoutAdmin',
  'verifyStudentDirectoryMasterEdit',
  'getEntrySheetData', 'saveEntrySheetInfo', 'importMissingEntryGrades', 'syncStudentDirectory', 'getStudentSyncStatus', 'getStudentDirectoryDetail', 'saveStudentDirectory', 'enableStudentDirectoryAutoSync',
]);
const WRITE_ACTIONS = new Set(['saveMeetingAttachment','saveEntrySheetInfo', 'importMissingEntryGrades', 'saveScore', 'deleteScore', 'saveReport', 'deleteReport', 'saveWish', 'saveWishResult', 'addSchool', 'updateSchool', 'deleteSchool', 'saveMeetingMemo', 'deleteMeetingMemo', 'addStaffMember', 'deleteStaffMember', 'saveStudentDirectory', 'syncStudentDirectory']);
const ADMIN_PERMISSION_LEVELS = new Set(['2', '3', '4']);
const STAFF_PERMISSION_LEVELS = new Set(['1', '2', '3', '4']);
// Grade-only sessions never authorize the directory or other management apps.
const GRADE_SESSION_PREFIX = 'seiseki-grade:';
const GRADE_ACTIONS = new Set([
  'getStudents', 'getStudentList', 'getAllScores', 'getStudentScores', 'getStudentGradeProfile',
  'saveScore', 'deleteScore', 'getAllReports', 'getReports', 'saveReport',
  'deleteReport', 'getAllWishes', 'getWish', 'saveWish', 'saveWishResult',
  'getSchools', 'addSchool', 'updateSchool', 'deleteSchool',
  'getMeetingBootstrap', 'getMeetingMemos', 'saveMeetingMemo', 'deleteMeetingMemo', 'saveMeetingAttachment', 'getMeetingAttachment',
  'getStaffMembers', 'addStaffMember', 'deleteStaffMember',
  'reconcileLegacy', 'persistAdminSession', 'logoutAdmin', 'verifyStaffSession',
  'syncStudentDirectory', 'getStudentSyncStatus',
]);
const ADMIN_SESSION_REVERIFY_MS = 6 * 60 * 60 * 1000;
const GRADE_GAS_URL = 'https://script.google.com/macros/s/AKfycbypkUc0MqZ07E7pZRglNPeRM56WbCcuWaLpRzi9bVFcPklHDxaaLC7GfzG6ozTGCbEX/exec';
const STAFF_SESSION_API_URL = GRADE_GAS_URL;
const WISH_FIELDS = [
  'pub1name', 'pub1dept', 'pub2name', 'pub2dept', 'pub3name', 'pub3dept',
  'pri1name', 'pri1dept', 'pri2name', 'pri2dept', 'pri3name', 'pri3dept',
];

function env(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`Missing required secret: ${name}`);
  return value;
}

function commonApiEndpoint(raw: string): string {
  const url = new URL(raw);
  if (!url.pathname || url.pathname === '/') url.pathname = '/api';
  return url.toString();
}

async function verifyAdmin(token: unknown): Promise<JsonObject> {
  if (typeof token !== 'string' || !token.trim()) throw new ResponseError(401, 'AUTH_REQUIRED', 'Authentication required');
  const tokenHash = await sha256Text(token);
  const cached = await pg(query('seiseki_admin_sessions', { select:'staff_code,permission_level,expires_at,verified_at', token_hash:`eq.${tokenHash}`, limit:1 })) as JsonObject[];
  if (cached.length) {
    const session = cached[0];
    const unexpired = new Date(String(session.expires_at)).getTime() > Date.now();
    const allowed = token.startsWith(GRADE_SESSION_PREFIX)
      ? STAFF_PERMISSION_LEVELS : ADMIN_PERMISSION_LEVELS;
    if (unexpired && allowed.has(String(session.permission_level))) return session;
  }
  // Locally issued grade tokens must never fall back to a portal token check.
  if (token.startsWith(GRADE_SESSION_PREFIX)) {
    throw new ResponseError(401, 'AUTH_REQUIRED', 'もう一度ログインしてください。');
  }
  const response = await fetch(commonApiEndpoint(STAFF_SESSION_API_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ action: 'verifySystemPortal', systemPortalSessionToken: token }),
  });
  const result = await response.json().catch(() => ({})) as JsonObject;
  if (!response.ok || result.success !== true) throw new ResponseError(401, 'AUTH_REQUIRED', 'Authentication required');
  if (!ADMIN_PERMISSION_LEVELS.has(String(result.permissionLevel ?? ''))) {
    throw new ResponseError(403, 'ADMIN_FORBIDDEN', 'Administrator permission required');
  }
  await pg(query('seiseki_admin_sessions', { on_conflict:'token_hash' }), {
    method:'POST', headers:{ Prefer:'resolution=merge-duplicates,return=minimal' },
    body:JSON.stringify({ token_hash:tokenHash, staff_code:String(result.code ?? ''), permission_level:String(result.permissionLevel), expires_at:String(result.expiresAt || new Date(Date.now() + 8 * 3600e3).toISOString()), verified_at:new Date().toISOString() }),
  });
  return result;
}

function requireActionPermission(session: JsonObject, token: unknown, action: string, centralVerdict:JsonObject|null=null): void {
  if (String(token).startsWith(GRADE_SESSION_PREFIX) && !GRADE_ACTIONS.has(action)) {
    throw new ResponseError(403, 'APP_FORBIDDEN', 'このアプリには権限2以上が必要です。');
  }
  const level = String(session.permission_level ?? session.permissionLevel ?? '');
  if (action === 'syncStudentDirectory' && !ADMIN_PERMISSION_LEVELS.has(level)) {
    throw new ResponseError(403, 'ADMIN_FORBIDDEN', '生徒マスタの同期には権限2以上が必要です。');
  }
  const masterEdit=['verifyStudentDirectoryMasterEdit','saveStudentDirectory'].includes(action);
  if(action==='saveEntrySheetInfo' && !ADMIN_PERMISSION_LEVELS.has(level)) throw new ResponseError(403,'ENTRY_EDITOR_REQUIRED','入塾時情報の保存には権限2以上が必要です。');
  const featurePolicyApplied=masterEdit&&centralVerdict?.allowed===true&&centralVerdict?.evaluatedPermissionKey==='student-directory.master-edit';
  if (masterEdit && level !== '4' && !featurePolicyApplied) {
    throw new ResponseError(403, 'DIRECTORY_EDITOR_REQUIRED', '生徒マスタの保存には権限4でログインしてください。');
  }
  const allowed = featurePolicyApplied || GRADE_ACTIONS.has(action) ? STAFF_PERMISSION_LEVELS : ADMIN_PERMISSION_LEVELS;
  if (!allowed.has(level)) throw new ResponseError(403, 'APP_FORBIDDEN', 'このアプリを利用する権限がありません。');
}

async function loginStaff(payload: JsonObject): Promise<JsonObject> {
  const code = String(payload.code ?? '').trim();
  const password = String(payload.password ?? '');
  if (!code) throw new ResponseError(400, 'INVALID_LOGIN', '講師番号を入力してください。');
  const response = await fetch(GRADE_GAS_URL, {
    method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ action: 'staffLogin', code, password }),
  });
  const staff = await response.json().catch(() => ({})) as JsonObject;
  const permissionLevel = String(staff.permissionLevel ?? '').trim();
  if (!response.ok || staff.success !== true || !STAFF_PERMISSION_LEVELS.has(permissionLevel)) {
    throw new ResponseError(401, 'LOGIN_FAILED', String(staff.error || '講師番号・パスワード・権限を確認してください。'));
  }
  if (staff.code && String(staff.code) !== code) throw new ResponseError(401, 'LOGIN_FAILED', 'ログイン情報を確認してください。');
  const result: JsonObject = {
    success: true, code, name: String(staff.name ?? ''), permissionLevel,
    systemPortalSessionToken: String(staff.systemPortalSessionToken ?? ''),
    systemPortalExpiresAt: String(staff.systemPortalExpiresAt ?? ''),
  };
  if (permissionLevel === '1') {
    const token = GRADE_SESSION_PREFIX + crypto.randomUUID() + crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 8 * 3600e3).toISOString();
    await pg('seiseki_admin_sessions', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ token_hash: await sha256Text(token), staff_code: code,
        permission_level: permissionLevel, expires_at: expiresAt, verified_at: new Date().toISOString() }),
    });
    result.gradeSessionToken = token;
    result.gradeExpiresAt = expiresAt;
    // Never propagate an upstream management token to level 1.
    result.systemPortalSessionToken = '';
    result.systemPortalExpiresAt = '';
  } else if (!result.systemPortalSessionToken) {
    throw new ResponseError(401, 'LOGIN_FAILED', '管理用ログイン情報を取得できませんでした。');
  } else {
    // The trusted staffLogin response has already authenticated this staff member.
    // Save its issued session before returning; a second legacy round trip can
    // otherwise reject the newly issued token. Central permissions are still
    // checked by every authenticated action, including verifyStaffSession.
    const token = String(result.systemPortalSessionToken);
    const expiresAt = String(result.systemPortalExpiresAt || new Date(Date.now() + 8 * 3600e3).toISOString());
    if (token.startsWith(GRADE_SESSION_PREFIX) || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()) {
      throw new ResponseError(401, 'LOGIN_FAILED', '有効なログイン情報を取得できませんでした。');
    }
    await pg(query('seiseki_admin_sessions', { on_conflict: 'token_hash' }), {
      method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ token_hash: await sha256Text(token), staff_code: code,
        permission_level: permissionLevel, expires_at: expiresAt, verified_at: new Date().toISOString() }),
    });
  }
  return result;
}

class ResponseError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

class DatabaseRequestError extends Error {
  constructor(readonly status: number, readonly body: JsonObject) {
    super(String(body.message ?? `Database request failed (${status})`));
  }
}

function json(body: JsonObject, status = 200): Response {
  return Response.json(body, { status, headers: CORS_HEADERS });
}

function pgHeaders(prefer = ''): HeadersInit {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...(prefer ? { Prefer: prefer } : {}),
  };
}

async function pg(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(`${env('SUPABASE_URL').replace(/\/$/, '')}/rest/v1/${path}`, {
    ...init,
    headers: { ...pgHeaders(String((init.headers as Record<string, string> | undefined)?.Prefer ?? '')), ...(init.headers || {}) },
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  if (!response.ok) throw new DatabaseRequestError(response.status, (body && typeof body === 'object' ? body : { message:text }) as JsonObject);
  return body;
}

async function gas(action: string, payload: JsonObject = {}): Promise<JsonObject> {
  const response = await fetch(GRADE_GAS_URL, {
    method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ action, ...payload }),
  });
  const result = await response.json().catch(() => ({})) as JsonObject;
  if (!response.ok || result.success !== true) throw new Error(`Legacy ${action} failed: ${String(result.error ?? response.status)}`);
  return result;
}

function query(path: string, params: Record<string, unknown>): string {
  const url = new URL(`https://internal/${path}`);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== '' && value !== null && value !== undefined) url.searchParams.set(key, String(value));
  });
  return `${path}${url.search}`;
}

function positiveInt(value: unknown, fallback: number, max: number): number {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? Math.min(number, max) : fallback;
}

function numberOrNull(value: unknown): number | null {
  if (value === '' || value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function requiredInt(value: unknown, min: number, max: number, code: string, message: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new ResponseError(400, code, message);
  return number;
}

function boundedNumberOrNull(value: unknown, min: number, max: number, code: string, message: string): number | null {
  const number = numberOrNull(value);
  if (number !== null && (!Number.isFinite(number) || number < min || number > max)) throw new ResponseError(400, code, message);
  return number;
}

function completeTotal(values: Array<number | null>): number | null {
  return values.every(value => value !== null) ? values.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null;
}

function parseObject(value: unknown): JsonObject {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as JsonObject;
  if (typeof value !== 'string' || !value.trim()) return {};
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; }
  catch { return {}; }
}

function student(row: JsonObject): JsonObject {
  const status = String(row.enrollment_status ?? (row.active === false ? 'withdrawn' : 'active'));
  const flag = status === 'active' ? '1' : status === 'withdrawal_scheduled' ? '0' : '';
  return {
    id: row.student_code, studentId: row.student_code, studentCode: row.student_code,
    name: row.name ?? '', nameKana: row.name_kana ?? '', kana: row.name_kana ?? '', furigana: row.name_kana ?? '', campus: row.campus ?? '',
    grade: row.grade ?? '', school: row.school_name ?? '',
    admissionDate: row.admission_date ?? '', admissionDateText: row.admission_date_text ?? '',
    flag, enrollmentFlag: flag, enrollmentStatus: status,
    active: status === 'active', syncedAt: row.source_updated_at ?? row.updated_at ?? '',
  };
}

function score(row: JsonObject): JsonObject {
  return {
    id: row.id, studentId: row.student_code, name: row.student_name ?? '', campus: row.campus ?? '',
    grade: row.grade ?? '', school: row.school_name ?? '', year: row.school_year, term: row.test_number,
    jpn: row.japanese, soc: row.social, math: row.math, sci: row.science, eng: row.english,
    mus: row.music, art: row.art, pe: row.health_pe, tech: row.technology_home,
    total5: row.total_5, total9: row.total_9, rank5: row.rank_5, rank9: row.rank_9,
    avg_jpn: row.avg_japanese, avg_soc: row.avg_social, avg_math: row.avg_math,
    avg_sci: row.avg_science, avg_eng: row.avg_english, avg_total5: row.avg_total_5,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function report(row: JsonObject): JsonObject {
  return {
    id: row.id, studentId: row.student_code, name: row.student_name ?? '', campus: row.campus ?? '',
    grade: row.grade ?? '', school: row.school_name ?? '', year: row.school_year, semester: row.term,
    rp_jpn: row.japanese, rp_soc: row.social, rp_math: row.math, rp_sci: row.science, rp_eng: row.english,
    rp_mus: row.music, rp_art: row.art, rp_pe: row.health_pe, rp_tech: row.technology_home,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function wish(row: JsonObject): JsonObject {
  return {
    id: row.id, studentId: row.student_code, name: row.student_name ?? '', campus: row.campus ?? '',
    grade: row.grade ?? '', ...(parseObject(row.wishes)), results: parseObject(row.results),
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

async function studentUuid(studentId: unknown): Promise<string> {
  const code = String(studentId ?? '').trim();
  if (!code) throw new ResponseError(400, 'INVALID_STUDENT', 'studentId is required');
  const rows = await pg(query('students', { select: 'id', student_code: `eq.${code}`, limit: 1 })) as JsonObject[];
  if (!rows.length) throw new ResponseError(404, 'STUDENT_NOT_FOUND', 'Student not found');
  return String(rows[0].id);
}

async function getStudents(payload: JsonObject): Promise<JsonObject> {
  const limit = positiveInt(payload.limit, 1000, 1000);
  const offset = positiveInt(payload.offset, 0, 100000);
  const params: Record<string, unknown> = {
    select: 'student_code,name,name_kana,campus,grade,school_name,active,enrollment_status,source_updated_at,updated_at,admission_date,admission_date_text',
    order: 'active.desc,campus.asc,grade.asc,student_code.asc', limit, offset,
  };
  if (payload.campus) params.campus = String(payload.campus)==='大手町'||String(payload.campus)==='大手'?'in.(大手,大手町)':`eq.${payload.campus}`;
  if (Array.isArray(payload.grades) && payload.grades.length) params.grade = `in.(${payload.grades.map(String).join(',')})`;
  else if (payload.grade) params.grade = `eq.${payload.grade}`;
  if (payload.school) params.school_name = `eq.${payload.school}`;
  if (payload.activeOnly === true) params.active = 'eq.true';
  if (payload.withdrawnOnly === true) params.active = 'eq.false';
  if (payload.q) {
    const safe = String(payload.q).replace(/[()*.,]/g, ' ').trim();
    if (safe) params.or = `(name.ilike.*${safe}*,student_code.ilike.*${safe}*)`;
  }
  const rows = await pg(query('students', params)) as JsonObject[];
  // The directory mirror already contains timetable AI (standard course).
  // Return only course, never contact details or editable master data.
  const courses = new Map<string, string>();
  if (rows.length) {
    const codes = rows.map(row => String(row.student_code)).filter(code => /^\d{1,10}$/.test(code));
    if (codes.length) {
      const details = await pg(query('student_directory_details', {
        select: 'student_code,course:detail->student->>course',
        student_code: `in.(${codes.join(',')})`, limit: 1000,
      })) as JsonObject[];
      for (const detail of details) courses.set(String(detail.student_code), String(detail.course ?? ''));
    }
  }
  return { success: true, students: rows.map(row => ({ ...student(row), course: courses.get(String(row.student_code)) || '' })), hasMore: rows.length === limit, limit, offset, source: 'supabase' };
}

async function readScores(payload: JsonObject, all: boolean): Promise<JsonObject> {
  const params: Record<string, unknown> = { select: '*', order: 'school_year.desc,test_number.desc', limit: positiveInt(payload.limit, 1000, 2000), offset: positiveInt(payload.offset, 0, 100000) };
  if (!all || payload.studentId) params.student_code = `eq.${payload.studentId}`;
  if (payload.year) params.school_year = `eq.${payload.year}`;
  if (payload.year) params.school_year = `eq.${payload.year}`;
  if (payload.term) params.test_number = `eq.${payload.term}`;
  if (payload.campus) params.campus = String(payload.campus)==='大手町'||String(payload.campus)==='大手'?'in.(大手,大手町)':`eq.${payload.campus}`;
  const rows = await pg(query('test_scores_with_students', params)) as JsonObject[];
  const admissions = !all && payload.studentId ? await pg(query('students', {select:'admission_date,admission_date_text',student_code:`eq.${payload.studentId}`,limit:1})) as JsonObject[] : [];
  return { success: true, scores: rows.map(score), admissionDate:admissions[0]?.admission_date ?? '', admissionDateText:admissions[0]?.admission_date_text ?? '', source: 'supabase' };
}

async function readReports(payload: JsonObject, all: boolean): Promise<JsonObject> {
  const params: Record<string, unknown> = { select: '*', order: 'school_year.desc,term.desc', limit: positiveInt(payload.limit, 1000, 2000), offset: positiveInt(payload.offset, 0, 100000) };
  if (!all || payload.studentId) params.student_code = `eq.${payload.studentId}`;
  if (payload.year) params.school_year = `eq.${payload.year}`;
  if (payload.semester) params.term = `eq.${payload.semester}`;
  if (payload.campus) params.campus = String(payload.campus)==='大手町'||String(payload.campus)==='大手'?'in.(大手,大手町)':`eq.${payload.campus}`;
  const rows = await pg(query('report_cards_with_students', params)) as JsonObject[];
  return { success: true, data: rows.map(report), reports: rows.map(report), source: 'supabase' };
}

async function readWishes(payload: JsonObject, all: boolean): Promise<JsonObject> {
  const params: Record<string, unknown> = { select: '*', order: 'updated_at.desc', limit: positiveInt(payload.limit, 1000, 2000), offset: positiveInt(payload.offset, 0, 100000) };
  if (!all || payload.studentId) params.student_code = `eq.${payload.studentId}`;
  if (payload.campus) params.campus = String(payload.campus)==='大手町'||String(payload.campus)==='大手'?'in.(大手,大手町)':`eq.${payload.campus}`;
  const rows = await pg(query('school_preferences_with_students', params)) as JsonObject[];
  const wishes = rows.map(wish);
  return all ? { success: true, wishes, source: 'supabase' } : { success: true, wish: wishes[0] ?? null, source: 'supabase' };
}

async function entryInfoState(payload:JsonObject) {
 const code=String(payload.studentId||'');
 if(!/^\d{1,10}$/.test(code))throw new ResponseError(400,'STUDENT_REQUIRED','生徒番号が必要です。');
 const students=await pg(query('students',{select:'id',student_code:`eq.${code}`,limit:1})) as JsonObject[];
 if(!students[0])throw new ResponseError(404,'STUDENT_NOT_FOUND','生徒が見つかりません。');
 const [source,edits]=await Promise.all([
  gas('getEntrySheetData',{studentId:code,systemPortalSessionToken:payload.token}),
  pg(query('student_entry_info_edits',{student_id:`eq.${students[0].id}`,limit:1})) as Promise<JsonObject[]>
 ]);
 const original=(source.data||null) as JsonObject|null;
 if(original&&String(original.studentId)!==code)throw new ResponseError(400,'STUDENT_MISMATCH','生徒番号が一致しません。');
 // Master info is unrelated to entry-sheet edits; only original entry fields form the version.
 const versionData={...original};delete versionData.masterInfo;
 const sourceVersion=await sha256Text(JSON.stringify(versionData));
 const edit=edits[0],revision=String(edit?.revision||'');
 const data=edit&&edit.source_version===sourceVersion?mergeEntryEdit(original,edit.values as JsonObject):original;
 return {studentUuid:String(students[0].id),code,sourceVersion,revision,data,editedAt:edit?.source_version===sourceVersion?edit.updated_at:null};
}
async function readEntryInfo(payload:JsonObject):Promise<JsonObject> {
 const s=await entryInfoState(payload);
 return {success:true,data:s.data?{...s.data,studentId:s.code}:null,sourceVersion:s.sourceVersion,revision:s.revision,editedAt:s.editedAt};
}
async function saveEntryInfo(payload:JsonObject):Promise<JsonObject> {
 let values:JsonObject;try{values=cleanEntryEdit(payload.values);}catch(e){throw new ResponseError(400,'ENTRY_INVALID',String((e as Error).message));}
 const state=await entryInfoState(payload);
 if(state.sourceVersion!==payload.sourceVersion||state.revision!==String(payload.revision||''))throw new ResponseError(409,'ENTRY_CHANGED','他の変更があります。再取得してから編集してください。');
 // Validate original AI without changing any grades, master fields or image references.
 mergeEntryEdit(state.data,values);
 const row={student_id:state.studentUuid,source_version:state.sourceVersion,values,revision:crypto.randomUUID(),updated_at:new Date().toISOString()};
 const written=state.revision
  ?await pg(query('student_entry_info_edits',{student_id:`eq.${state.studentUuid}`,revision:`eq.${state.revision}`}),{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(row)}) as JsonObject[]
  :await pg(query('student_entry_info_edits',{on_conflict:'student_id'}),{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify(row)}) as JsonObject[];
 if(!written.length)throw new ResponseError(409,'ENTRY_CHANGED','他の変更があります。再取得してから編集してください。');
 return {success:true,data:{...mergeEntryEdit(state.data,values),studentId:state.code},sourceVersion:state.sourceVersion,revision:row.revision,editedAt:row.updated_at};
}

async function importMissingEntryGrades(payload: JsonObject): Promise<JsonObject> {
 const id=String(payload.studentId||'');
 if(!/^\d{1,10}$/.test(id))throw new ResponseError(400,'STUDENT_REQUIRED','生徒番号が必要です。');
 const students=await pg(query('students',{select:'id,grade',student_code:`eq.${id}`,limit:1})) as JsonObject[];
 if(!students[0])throw new ResponseError(404,'STUDENT_NOT_FOUND','生徒が見つかりません。');
 // Only use the saved sheet for this exact student; no client-provided grades.
 const entry=await gas('getEntrySheetData',{studentId:id,systemPortalSessionToken:payload.token});
 const d=entry.data as JsonObject|null;
 if(!d)return {success:true,addedScores:0,addedReports:0,protectedScores:0,protectedReports:0,warnings:[]};
 if(String(d.studentId)!==id)throw new ResponseError(400,'STUDENT_MISMATCH','生徒番号が一致しません。');
 const memo=String(d.ocrMemo||''),pos=memo.indexOf('AI_JSON:');
 if(pos<0)return {success:true,addedScores:0,addedReports:0,protectedScores:0,protectedReports:0,warnings:[]};
 let ai:JsonObject;try{ai=JSON.parse(memo.slice(pos+8));}catch{throw new ResponseError(400,'ENTRY_JSON_INVALID','エントリーシートの読み取りデータが不正です。');}
 const now=new Date(),jp=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Tokyo',year:'numeric',month:'numeric'}).formatToParts(now);
 const year=Number(jp.find(p=>p.type==='year')?.value),month=Number(jp.find(p=>p.type==='month')?.value);
 const rows=entryGradeRows(ai,students[0],year-(month<4?1:0));
 if(!rows.scores.length&&!rows.reports.length)return {success:true,addedScores:0,addedReports:0,protectedScores:0,protectedReports:0,warnings:rows.warnings};
 // Legacy reads must succeed too: an unavailable old store never means blank.
 const [dbScores,dbReports,legacyScores,legacyReports]=await Promise.all([
  pg(query('test_scores',{select:'school_year,test_number',student_id:`eq.${students[0].id}`})) as Promise<JsonObject[]>,
  pg(query('report_cards',{select:'school_year,term',student_id:`eq.${students[0].id}`})) as Promise<JsonObject[]>,
  gas('getStudentScores',{studentId:id,systemPortalSessionToken:payload.token}),
  gas('getReports',{studentId:id,systemPortalSessionToken:payload.token})
 ]);
 if(!Array.isArray(legacyScores.scores)||!Array.isArray(legacyReports.data))throw new Error('Legacy grade response is invalid');
 const scores=missingEntryRows(rows.scores,dbScores,legacyScores.scores as JsonObject[],false);
 const reports=missingEntryRows(rows.reports,dbReports,legacyReports.data as JsonObject[],true);
 // Unique constraints enforce DO NOTHING even if a teacher saves concurrently.
 const insert=async(table:string,keys:string,data:JsonObject[])=>data.length?await pg(query(table,{on_conflict:keys}),{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify(data)}) as JsonObject[]:[];
 const addedScores=await insert('test_scores','student_id,school_year,test_number',scores);
 const addedReports=await insert('report_cards','student_id,school_year,term',reports);
 return {success:true,addedScores:addedScores.length,addedReports:addedReports.length,protectedScores:rows.scores.length-addedScores.length,protectedReports:rows.reports.length-addedReports.length,warnings:rows.warnings,source:'supabase'};
}

async function saveScore(payload: JsonObject): Promise<JsonObject> {
  const schoolYear = requiredInt(payload.year, 2000, 2100, 'INVALID_SCORE_KEY', '年度を正しく入力してください。');
  const testNumber = requiredInt(payload.term, 1, 6, 'INVALID_SCORE_KEY', '回次は1〜6で入力してください。');
  const subjects = ['jpn','soc','math','sci','eng','mus','art','pe','tech']
    .map(key => boundedNumberOrNull(payload[key], 0, 100, 'INVALID_SCORE', '点数は0〜100で入力してください。'));
  if (subjects.every(value => value === null)) throw new ResponseError(400, 'EMPTY_SCORE', '点数を1科目以上入力してください。');
  const rank5 = payload.rank5 === '' || payload.rank5 == null ? null : requiredInt(payload.rank5, 1, 100000, 'INVALID_SCORE', '順位は1以上の整数で入力してください。');
  const rank9 = payload.rank9 === '' || payload.rank9 == null ? null : requiredInt(payload.rank9, 1, 100000, 'INVALID_SCORE', '順位は1以上の整数で入力してください。');
  const averages = ['avg_jpn','avg_soc','avg_math','avg_sci','avg_eng']
    .map(key => boundedNumberOrNull(payload[key], 0, 100, 'INVALID_SCORE', '平均点は0〜100で入力してください。'));
  const averageTotal5 = boundedNumberOrNull(payload.avg_total5, 0, 500, 'INVALID_SCORE', '5科平均は0〜500で入力してください。');
  const studentId = await studentUuid(payload.studentId);
  const row = {
    student_id: studentId, school_year: schoolYear, test_number: testNumber,
    japanese: subjects[0], social: subjects[1], math: subjects[2], science: subjects[3], english: subjects[4],
    music: subjects[5], art: subjects[6], health_pe: subjects[7], technology_home: subjects[8],
    total_5: completeTotal(subjects.slice(0, 5)), total_9: completeTotal(subjects), rank_5: rank5, rank_9: rank9,
    avg_japanese: averages[0], avg_social: averages[1], avg_math: averages[2],
    avg_science: averages[3], avg_english: averages[4], avg_total_5: averageTotal5,
    updated_at: new Date().toISOString(),
  };
  const originalYear = payload.originalYear == null ? null : Number(payload.originalYear);
  const originalTerm = payload.originalTerm == null ? null : Number(payload.originalTerm);
  if (payload.isNew === true) {
    const inserted = await pg(query('test_scores', { on_conflict: 'student_id,school_year,test_number' }), { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify(row) }) as JsonObject[];
    if (!inserted.length) throw new ResponseError(409, 'DUPLICATE_SCORE', '同じ年度・回次のテスト成績が既にあります。');
  } else if (Number.isInteger(originalYear) && Number.isInteger(originalTerm)) {
    const updated = await pg(query('test_scores', { student_id:`eq.${studentId}`, school_year:`eq.${originalYear}`, test_number:`eq.${originalTerm}` }), { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) }) as JsonObject[];
    if (!updated.length) throw new ResponseError(409, 'SCORE_CHANGED', '対象の成績が変更または削除されています。再読み込みしてください。');
  } else {
    await pg(query('test_scores', { on_conflict: 'student_id,school_year,test_number' }), { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row) });
  }
  return mirror({ ...payload, year:schoolYear, term:testNumber, total5:row.total_5, total9:row.total_9 });
}

async function saveReport(payload: JsonObject): Promise<JsonObject> {
  const schoolYear = requiredInt(payload.year, 2000, 2100, 'INVALID_REPORT_KEY', '年度を正しく入力してください。');
  const semester = String(payload.semester ?? '').trim();
  if (!['1学期','2学期','3学期','前期','後期'].includes(semester)) throw new ResponseError(400, 'INVALID_REPORT_KEY', '学期を正しく選択してください。');
  const ratings = ['rp_jpn','rp_soc','rp_math','rp_sci','rp_eng','rp_mus','rp_art','rp_pe','rp_tech'].map(key => numberOrNull(payload[key]));
  if (ratings.some(value => value !== null && (!Number.isInteger(value) || value < 1 || value > 5))) throw new ResponseError(400, 'INVALID_REPORT', 'Report ratings must be integers from 1 to 5');
  if (ratings.every(value => value === null)) throw new ResponseError(400, 'EMPTY_REPORT', '評定を1科目以上入力してください。');
  const studentId = await studentUuid(payload.studentId);
  const total5 = completeTotal(ratings.slice(0, 5));
  const total9 = completeTotal(ratings);
  const row = {
    student_id: studentId, school_year: schoolYear, term: semester,
    japanese: ratings[0], social: ratings[1], math: ratings[2], science: ratings[3], english: ratings[4],
    music: ratings[5], art: ratings[6], health_pe: ratings[7], technology_home: ratings[8],
    updated_at: new Date().toISOString(),
  };
  const originalYear = payload.originalYear == null ? null : Number(payload.originalYear);
  const originalSemester = payload.originalSemester == null ? null : String(payload.originalSemester);
  if (payload.isNew === true) {
    const inserted = await pg(query('report_cards', { on_conflict: 'student_id,school_year,term' }), { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify(row) }) as JsonObject[];
    if (!inserted.length) throw new ResponseError(409, 'DUPLICATE_REPORT', '同じ年度・学期の通知表が既にあります。');
  } else if (Number.isInteger(originalYear) && originalSemester) {
    const updated = await pg(query('report_cards', { student_id:`eq.${studentId}`, school_year:`eq.${originalYear}`, term:`eq.${originalSemester}` }), { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) }) as JsonObject[];
    if (!updated.length) throw new ResponseError(409, 'REPORT_CHANGED', '対象の通知表が変更または削除されています。再読み込みしてください。');
  } else {
    await pg(query('report_cards', { on_conflict: 'student_id,school_year,term' }), { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row) });
  }
  return mirror({ ...payload, year:schoolYear, semester, total5, total9 });
}

async function saveWish(payload: JsonObject): Promise<JsonObject> {
  const wishes = Object.fromEntries(WISH_FIELDS.map(key => [key, String(payload[key] ?? '')]));
  const row = { student_id: await studentUuid(payload.studentId), school_year: Number(payload.year ?? 0), wishes, results: parseObject(payload.results) };
  await pg(query('school_preferences', { on_conflict: 'student_id,school_year' }), { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row) });
  return mirror(payload);
}

async function saveWishResult(payload: JsonObject): Promise<JsonObject> {
  const current = await readWishes(payload, false);
  const result = parseObject((current.wish as JsonObject | null)?.results);
  result[String(payload.key ?? '')] = payload.value;
  return saveWish({ ...((current.wish as JsonObject | null) ?? {}), ...payload, action: 'saveWish', results: JSON.stringify(result) });
}

async function remove(payload: JsonObject, table: string, thirdColumn: string, thirdValue: unknown): Promise<JsonObject> {
  const path = query(table, { student_id: `eq.${await studentUuid(payload.studentId)}`, school_year: `eq.${payload.year}`, [thirdColumn]: `eq.${thirdValue}` });
  await pg(path, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  return mirror(payload);
}

async function getSchools(): Promise<JsonObject> {
  const rows = await pg(query('schools', { select: 'name,term_count,semester_type,schedule,schedule_url,memo,created_at', order: 'name.asc', limit: 2000 })) as JsonObject[];
  return { success: true, schools: rows.map(row => ({ name: row.name, termCount: row.term_count, semType: row.semester_type ?? '3term', testSchedule: row.schedule ?? {}, scheduleUrl: row.schedule_url ?? '', scheduleMemo: row.memo ?? '', createdAt: row.created_at })), source: 'supabase' };
}

async function saveSchool(payload: JsonObject): Promise<JsonObject> {
  const name = String(payload.name ?? '').trim();
  if (!name) throw new ResponseError(400, 'INVALID_SCHOOL', 'School name is required');
  const row = {
    name, term_count: numberOrNull(payload.termCount), semester_type: String(payload.semType ?? '3term'),
    schedule: parseObject(payload.testSchedule), schedule_url: String(payload.scheduleUrl ?? ''), memo: String(payload.scheduleMemo ?? ''),
  };
  await pg(query('schools', { on_conflict: 'name' }), { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row) });
  return mirror(payload);
}

async function deleteSchool(payload: JsonObject): Promise<JsonObject> {
  const name = String(payload.name ?? '').trim();
  if (!name) throw new ResponseError(400, 'INVALID_SCHOOL', 'School name is required');
  await pg(query('schools', { name: `eq.${name}` }), { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  return mirror(payload);
}

async function sha256(rows: unknown[]): Promise<string> {
  const canonical = rows.map(row => JSON.stringify(row)).sort().join('\n');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}


function meetingMemo(row: JsonObject): JsonObject {
  return {
    id: row.id, date: row.memo_date, studentId: row.student_code,
    name: row.student_name ?? '', campus: row.campus ?? '', grade: row.grade ?? '',
    school: row.school_name ?? '', counterpart: row.contact_person ?? '',
    content: row.content ?? '', staff: row.staff_name ?? '', attachments: row.attachments ?? [],
    createdAt: row.created_at ?? '', updatedAt: row.updated_at ?? '',
  };
}

function meetingStaff(row: JsonObject): JsonObject {
  return {
    name: row.name ?? '', email: row.email ?? '',
    notify: row.notify_ote === true,
    notifyOte: row.notify_ote === true,
    notifyJinryo: row.notify_jinryo === true,
  };
}

async function meetingStorage(mode:string,path:string,bytes?:Uint8Array,mime?:string):Promise<unknown>{
 const base=env('SUPABASE_URL').replace(/\/$/,'')+'/storage/v1';
 const route=mode==='sign'?'/object/sign/':'/object/';
 const response=await fetch(base+route+'step-meeting-files/'+path,{method:'POST',headers:{...pgHeaders(), 'Content-Type':mode==='sign'?'application/json':String(mime),...(mode==='upload'?{'x-upsert':'true'}:{})},body:mode==='sign'?JSON.stringify({expiresIn:300}):(bytes?new Uint8Array(bytes).buffer:undefined)});
 if(!response.ok)throw new ResponseError(502,'ATTACHMENT_STORAGE','添付ファイルの保存・取得に失敗しました。もう一度お試しください。');
 if(mode==='sign'){const data=await response.json();return base+data.signedURL;}
 return null;
}

async function readMeetingMemos(payload: JsonObject): Promise<JsonObject> {
  const params: Record<string, unknown> = {
    select: '*',
    order: 'memo_date.desc,updated_at.desc',
    limit: positiveInt(payload.limit, 2000, 5000),
  };
  if (payload.studentId) params.student_code = `eq.${String(payload.studentId)}`;
  if (payload.staff) params.staff_name = `eq.${String(payload.staff)}`;
  if (payload.counterpart && payload.counterpart !== '他') params.contact_person = `eq.${String(payload.counterpart)}`;
  if (payload.counterpart === '他') params.contact_person = 'like.他*';
  if (payload.campus) params.campus = String(payload.campus)==='大手町'||String(payload.campus)==='大手'?'in.(大手,大手町)':`eq.${String(payload.campus)}`;
  if (payload.q) {
    const safe = String(payload.q).replace(/[()*.,%_]/g, ' ').trim();
    if (safe) params.or = `(student_code.ilike.*${safe}*,student_name.ilike.*${safe}*,content.ilike.*${safe}*,staff_name.ilike.*${safe}*)`;
  }
  const rows = await pg(query('meeting_memos', params)) as JsonObject[];
  return { success: true, memos: rows.map(meetingMemo), source: 'supabase' };
}

async function readMeetingStaff(): Promise<JsonObject> {
  const rows = await pg(query('meeting_staff', { select: '*', order: 'name.asc' })) as JsonObject[];
  return { success: true, staffMembers: rows.map(meetingStaff), staff: rows.map(row => String(row.name ?? '')), source: 'supabase' };
}

async function saveMeetingMemo(payload: JsonObject): Promise<JsonObject> {
  const id = String(payload.id ?? '').trim() || crypto.randomUUID();
  const studentId = String(payload.studentId ?? '').trim();
  const memoDate = String(payload.date ?? '').trim();
  const content = String(payload.content ?? '').trim();
  const staffName = String(payload.staff ?? '').trim();
  if (!studentId || !memoDate || !content || !staffName) {
    throw new ResponseError(400, 'INVALID_MEETING_MEMO', 'studentId, date, content and staff are required');
  }
  const [studentRows, existingRows] = await Promise.all([
    pg(query('students', { select: 'student_code,name,campus,grade,school_name', student_code: `eq.${studentId}`, limit: 1 })) as Promise<JsonObject[]>,
    pg(query('meeting_memos', { select: '*', id: `eq.${id}`, limit: 1 })) as Promise<JsonObject[]>,
  ]);
  if (!studentRows.length) throw new ResponseError(404, 'STUDENT_NOT_FOUND', 'Student not found');
  const studentRow = studentRows[0];
  if(existingRows[0]?.student_code!==undefined && existingRows[0].student_code!==studentId && (existingRows[0].attachments as unknown[])?.length) throw new ResponseError(400,'ATTACHMENT_STUDENT','添付のあるメモの生徒は変更できません。');
  const attachments=await resolveMeetingFiles(payload.attachmentIds,existingRows[0],id,studentId,{pg});
  const now = new Date().toISOString();
  const row = {
    id, memo_date: memoDate, student_code: studentId,
    student_name: String(studentRow.name ?? ''), campus: String(studentRow.campus ?? ''),
    grade: String(studentRow.grade ?? ''), school_name: String(studentRow.school_name ?? ''),
    contact_person: String(payload.counterpart ?? ''), content, staff_name: staffName, attachments,
    created_at: existingRows[0]?.created_at ?? now, updated_at: now,
  };
  const saved = await pg(query('meeting_memos', { on_conflict: 'id', select: '*' }), {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(row),
  }) as JsonObject[];
  let email: unknown = undefined;
  let warning = '';
  if (payload.sendEmail === true) {
    try {
      const legacy = await gas('saveMeetingMemo', { ...payload, id });
      email = legacy.email;
    } catch {
      warning = 'メモは保存しましたが、メール送信を確認できませんでした。';
      email = { sent: false };
    }
  } else {
    await mirror({ ...payload, id, action: 'saveMeetingMemo' });
  }
  return { success: true, memo: meetingMemo(saved[0] ?? row), email, warning, source: 'supabase' };
}

async function deleteMeetingMemo(payload: JsonObject): Promise<JsonObject> {
  const id = String(payload.id ?? '').trim();
  if (!id) throw new ResponseError(400, 'INVALID_MEETING_MEMO', 'id is required');
  await pg(query('meeting_memos', { id: `eq.${id}` }), {
    method: 'DELETE', headers: { Prefer: 'return=minimal' },
  });
  await mirror(payload);
  return { success: true, source: 'supabase', mirrorStatus: 'queued' };
}

async function saveMeetingStaff(payload: JsonObject): Promise<JsonObject> {
  const name = String(payload.name ?? '').trim();
  if (!name) throw new ResponseError(400, 'INVALID_STAFF', 'name is required');
  const now = new Date().toISOString();
  await pg(query('meeting_staff', { on_conflict: 'name' }), {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      name, email: String(payload.email ?? '').trim(),
      notify_ote: payload.notifyOte === true || payload.notify === true,
      notify_jinryo: payload.notifyJinryo === true, updated_at: now,
    }),
  });
  await mirror(payload);
  return readMeetingStaff();
}

async function deleteMeetingStaff(payload: JsonObject): Promise<JsonObject> {
  const name = String(payload.name ?? '').trim();
  if (!name) throw new ResponseError(400, 'INVALID_STAFF', 'name is required');
  await pg(query('meeting_staff', { name: `eq.${name}` }), {
    method: 'DELETE', headers: { Prefer: 'return=minimal' },
  });
  await mirror(payload);
  return readMeetingStaff();
}

async function sha256Text(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function latestByNaturalKey(rows: JsonObject[], key: (row: JsonObject) => string): JsonObject[] {
  const latest = new Map<string, JsonObject>();
  for (const row of rows) {
    const naturalKey = key(row);
    const current = latest.get(naturalKey);
    if (!current || String(row.updatedAt ?? '') >= String(current.updatedAt ?? '')) latest.set(naturalKey, row);
  }
  return [...latest.values()];
}

async function reconcileLegacy(): Promise<JsonObject> {
  const [studentResult, scoreResult, reportResult, wishResult, schoolResult] = await Promise.all([
    gas('getStudentList'), gas('getAllScores'), gas('getAllReports'), gas('getAllWishes'), gas('getSchools'),
  ]);
  const legacyStudents = Array.isArray(studentResult.students) ? studentResult.students as JsonObject[] : [];
  // The legacy GAS student list does not always include furigana. Preserve the
  // verified kana already stored in Supabase instead of overwriting it with null.
  const existingStudents = await pg(query('students', { select: 'student_code,name_kana', limit: 5000 })) as JsonObject[];
  const existingKanaByCode = new Map(existingStudents.map(item => [
    String(item.student_code ?? '').trim(),
    String(item.name_kana ?? '').trim(),
  ]));
  const masterStudentRows = legacyStudents.map(item => {
    const studentCode = String(item.id ?? item.studentId ?? '').trim();
    return {
      student_code: studentCode, name: String(item.name ?? '').trim(),
      name_kana: String(item.nameKana ?? item.kana ?? existingKanaByCode.get(studentCode) ?? '').trim() || null,
      campus: String(item.campus ?? '').trim() || null,
      grade: String(item.grade ?? '').trim() || null, school_name: String(item.school ?? '').trim() || null,
      active: String(item.enrollmentFlag ?? item.flag ?? '').trim() === '1',
      enrollment_status: String(item.enrollmentFlag ?? item.flag ?? '').trim() === '1'
        ? 'active'
        : String(item.enrollmentFlag ?? item.flag ?? '').trim() === '0'
          ? 'withdrawal_scheduled'
          : 'withdrawn',
      source_updated_at: item.syncedAt || new Date().toISOString(),
    };
  }).filter(row => row.student_code && row.name);
  const masterCodes = new Set(masterStudentRows.map(row => row.student_code));
  const linkedRecords = [
    ...(Array.isArray(scoreResult.scores) ? scoreResult.scores as JsonObject[] : []),
    ...(Array.isArray(reportResult.data) ? reportResult.data as JsonObject[] : []),
    ...(Array.isArray(wishResult.wishes) ? wishResult.wishes as JsonObject[] : []),
  ];
  const orphanByCode = new Map<string, JsonObject>();
  for (const item of linkedRecords) {
    const code = String(item.studentId ?? '').trim();
    if (code && !masterCodes.has(code) && !orphanByCode.has(code)) orphanByCode.set(code, item);
  }
  const orphanStudentRows = [...orphanByCode].map(([code, item]) => ({
    student_code:code, name:String(item.name ?? '').trim() || code, name_kana:existingKanaByCode.get(code) || null,
    campus:String(item.campus ?? '').trim() || null, grade:String(item.grade ?? '').trim() || null,
    school_name:String(item.school ?? '').trim() || null, active:false, enrollment_status:'withdrawn', source_updated_at:new Date().toISOString(),
  }));
  const studentRows = [...masterStudentRows, ...orphanStudentRows];
  if (studentRows.length) await pg(query('students', { on_conflict: 'student_code' }), { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(studentRows) });

  const savedStudents = await pg(query('students', { select: 'id,student_code', limit: 5000 })) as JsonObject[];
  const idByCode = new Map(savedStudents.map(item => [String(item.student_code), String(item.id)]));
  const scoreSource = latestByNaturalKey(Array.isArray(scoreResult.scores) ? scoreResult.scores as JsonObject[] : [], item => `${item.studentId}|${item.year}|${item.term}`);
  const scoreRows = scoreSource.map(item => ({
    student_id: idByCode.get(String(item.studentId)), school_year: Number(item.year), test_number: Number(item.term),
    japanese:numberOrNull(item.jpn), social:numberOrNull(item.soc), math:numberOrNull(item.math), science:numberOrNull(item.sci), english:numberOrNull(item.eng),
    music:numberOrNull(item.mus), art:numberOrNull(item.art), health_pe:numberOrNull(item.pe), technology_home:numberOrNull(item.tech),
    total_5:numberOrNull(item.total5), total_9:numberOrNull(item.total9), rank_5:numberOrNull(item.rank5), rank_9:numberOrNull(item.rank9),
    avg_japanese:numberOrNull(item.avg_jpn), avg_social:numberOrNull(item.avg_soc), avg_math:numberOrNull(item.avg_math), avg_science:numberOrNull(item.avg_sci), avg_english:numberOrNull(item.avg_eng), avg_total_5:numberOrNull(item.avg_total5),
  })).filter(row => row.student_id && Number.isInteger(row.school_year) && Number.isInteger(row.test_number));
  const reportSource = latestByNaturalKey(Array.isArray(reportResult.data) ? reportResult.data as JsonObject[] : [], item => `${item.studentId}|${item.year}|${item.semester}`);
  const reportRows = reportSource.map(item => ({
    student_id:idByCode.get(String(item.studentId)), school_year:Number(item.year), term:String(item.semester ?? ''),
    japanese:numberOrNull(item.rp_jpn), social:numberOrNull(item.rp_soc), math:numberOrNull(item.rp_math), science:numberOrNull(item.rp_sci), english:numberOrNull(item.rp_eng),
    music:numberOrNull(item.rp_mus), art:numberOrNull(item.rp_art), health_pe:numberOrNull(item.rp_pe), technology_home:numberOrNull(item.rp_tech),
  })).filter(row => row.student_id && Number.isInteger(row.school_year) && row.term);
  const wishSource = latestByNaturalKey(Array.isArray(wishResult.wishes) ? wishResult.wishes as JsonObject[] : [], item => `${item.studentId}|${item.year ?? 0}`);
  const wishRows = wishSource.map(item => ({
    student_id:idByCode.get(String(item.studentId)), school_year:Number(item.year ?? 0),
    wishes:Object.fromEntries(WISH_FIELDS.map(key => [key, String(item[key] ?? '')])), results:parseObject(item.results),
  })).filter(row => row.student_id);
  const schoolRows = (Array.isArray(schoolResult.schools) ? schoolResult.schools as JsonObject[] : []).map(item => ({
    name:String(item.name ?? '').trim(), term_count:numberOrNull(item.termCount), semester_type:String(item.semType ?? '3term'),
    schedule:parseObject(item.testSchedule), schedule_url:String(item.scheduleUrl ?? ''), memo:String(item.scheduleMemo ?? ''),
  })).filter(row => row.name);
  if (scoreRows.length) await pg(query('test_scores', { on_conflict:'student_id,school_year,test_number' }), { method:'POST', headers:{ Prefer:'resolution=merge-duplicates,return=minimal' }, body:JSON.stringify(scoreRows) });
  if (reportRows.length) await pg(query('report_cards', { on_conflict:'student_id,school_year,term' }), { method:'POST', headers:{ Prefer:'resolution=merge-duplicates,return=minimal' }, body:JSON.stringify(reportRows) });
  if (wishRows.length) await pg(query('school_preferences', { on_conflict:'student_id,school_year' }), { method:'POST', headers:{ Prefer:'resolution=merge-duplicates,return=minimal' }, body:JSON.stringify(wishRows) });
  if (schoolRows.length) await pg(query('schools', { on_conflict:'name' }), { method:'POST', headers:{ Prefer:'resolution=merge-duplicates,return=minimal' }, body:JSON.stringify(schoolRows) });
  const counts = { students:studentRows.length, test_scores:scoreRows.length, report_cards:reportRows.length, school_preferences:wishRows.length, schools:schoolRows.length };
  const hashes = { students:await sha256(studentRows), test_scores:await sha256(scoreRows), report_cards:await sha256(reportRows), school_preferences:await sha256(wishRows), schools:await sha256(schoolRows) };
  return { success:true, source:'supabase', counts, hashes };
}

async function deliverMirror(row: JsonObject): Promise<void> {
  const mutationId = String(row.mutation_id);
  const payload = parseObject(row.payload);
  try {
    const olderParams: Record<string, unknown> = {
      select:'mutation_id', status:'in.(pending,failed)', created_at:`lt.${row.created_at}`, order:'created_at.asc', limit:1,
    };
    if (payload.studentId) olderParams['payload->>studentId'] = `eq.${payload.studentId}`;
    const older = await pg(query('seiseki_admin_mirror_queue', olderParams)) as JsonObject[];
    if (older.length) return;
    const steps: JsonObject[] = [];
    if (payload.action === 'saveScore' && payload.originalYear != null && payload.originalTerm != null &&
        (String(payload.originalYear) !== String(payload.year) || String(payload.originalTerm) !== String(payload.term))) {
      steps.push({ action:'deleteScore', studentId:payload.studentId, year:payload.originalYear, term:payload.originalTerm, allowMissing:true });
    }
    if (payload.action === 'saveReport' && payload.originalYear != null && payload.originalSemester != null &&
        (String(payload.originalYear) !== String(payload.year) || String(payload.originalSemester) !== String(payload.semester))) {
      steps.push({ action:'deleteReport', studentId:payload.studentId, year:payload.originalYear, semester:payload.originalSemester, allowMissing:true });
    }
    steps.push(payload);
    for (const step of steps) {
      const response = await fetch(GRADE_GAS_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(step) });
      const result = await response.json().catch(() => ({}));
      const missingDelete = step.allowMissing === true && result?.success !== true && /見つかりません/.test(String(result?.error ?? ''));
      if (!response.ok || (result?.success !== true && !missingDelete)) throw new Error(result?.error || `mirror HTTP ${response.status}`);
    }
    await pg(query('seiseki_admin_mirror_queue', { mutation_id: `eq.${mutationId}` }), {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'mirrored', attempts: Number(row.attempts ?? 0) + 1, last_error: null, updated_at: new Date().toISOString() }),
    });
  } catch (error) {
    const attempts = Number(row.attempts ?? 0) + 1;
    const delaySeconds = Math.min(3600, 30 * (2 ** Math.min(attempts - 1, 7)));
    await pg(query('seiseki_admin_mirror_queue', { mutation_id: `eq.${mutationId}` }), {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'failed', attempts, last_error: String(error).slice(0, 1000), next_attempt_at: new Date(Date.now() + delaySeconds * 1000).toISOString(), updated_at: new Date().toISOString() }),
    });
    console.error('Google Sheet mirror failed', { mutationId, action: payload.action, attempts, error: String(error) });
  }
}

async function retryFailedMirrors(): Promise<void> {
  const rows = await pg(query('seiseki_admin_mirror_queue', { select: '*', status: 'in.(pending,failed)', next_attempt_at: `lte.${new Date().toISOString()}`, order: 'next_attempt_at.asc', limit: 5 })) as JsonObject[];
  for (const row of rows) await deliverMirror(row);
}

async function mirror(payload: JsonObject): Promise<JsonObject> {
  const mirrorPayload = { ...payload };
  delete mirrorPayload.token;
  const now = new Date().toISOString();
  const row = { mutation_id: String(payload.mutationId), action: String(payload.action), payload: mirrorPayload, status: 'pending', attempts: 0, next_attempt_at: now, created_at: now, updated_at: now };
  await pg(query('seiseki_admin_mirror_queue', { on_conflict: 'mutation_id' }), {
    method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify(row),
  });
  EdgeRuntime.waitUntil(deliverMirror(row));
  return { success: true, source: 'supabase', mirrorStatus: 'queued' };
}


async function persistAdminSession(payload: JsonObject): Promise<JsonObject> {
  const token = String(payload.token ?? '').trim();
  if (!token) throw new ResponseError(401, 'AUTH_REQUIRED', 'Authentication required');
  const tokenHash = await sha256Text(token);
  await pg(query('seiseki_admin_sessions', { token_hash: `eq.${tokenHash}` }), {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      expires_at: '2100-01-01T00:00:00.000Z',
      verified_at: new Date().toISOString(),
    }),
  });
  return { success: true, persistent: true };
}

async function logoutAdmin(payload: JsonObject): Promise<JsonObject> {
  const token = String(payload.token ?? '').trim();
  if (token) {
    const tokenHash = await sha256Text(token);
    await pg(query('seiseki_admin_sessions', { token_hash: `eq.${tokenHash}` }), {
      method: 'DELETE', headers: { Prefer: 'return=minimal' },
    });
    if (!token.startsWith(GRADE_SESSION_PREFIX)) {
      await gas('logoutSystemPortal', { systemPortalSessionToken: token });
    }
  }
  return { success: true };
}



function normalizeAdmissionDate(value: unknown): string | null {
  const match=String(value ?? '').trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if(!match)return null;
  const date=match[1]+'-'+match[2].padStart(2,'0')+'-'+match[3].padStart(2,'0');
  const check=new Date(date+'T00:00:00Z');
  return Number.isFinite(check.getTime())&&check.toISOString().slice(0,10)===date?date:null;
}
async function importMissingAdmissionDates(): Promise<void> {
  // Only new/unimported students touch the master. Display requests read Postgres only.
  const rows=await pg(query('students',{select:'student_code',admission_date_text:'is.null',active:'eq.true',limit:4,order:'student_code.desc'})) as JsonObject[];
  await Promise.all(rows.map(async row=>{
    try {
      const result=await gas('getEntrySheetData',{studentId:row.student_code});
      const data=parseObject(result.data),master=parseObject(data.masterInfo);
      const raw=String(master.colC ?? data.masterColumnC ?? '').trim();
      if(!result.data)return;
      await pg(query('students',{student_code:`eq.${row.student_code}`,admission_date_text:'is.null'}),{
        method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({admission_date:normalizeAdmissionDate(raw),admission_date_text:raw}),
      });
    }catch(error){console.warn('Admission import pending',String(row.student_code),String(error));}
  }));
}

async function putDirectoryDetails(details: JsonObject[], fetchedAt: string): Promise<number> {
  if (!Array.isArray(details) || !details.length || details.length > 1000) throw new Error('Invalid directory snapshot');
  const seen = new Set<string>();
  const rows = details.map(item => {
    const id = String((item.student as JsonObject)?.id ?? '');
    if (!/^\d{1,10}$/.test(id) || seen.has(id) || item.success !== true || !item.editable) throw new Error('Invalid directory detail');
    seen.add(id);
    return { student_code: id, detail: item, source_fetched_at: fetchedAt, updated_at: new Date().toISOString() };
  });
  // The same verified snapshot must also maintain the index used by search and grades.
  // Only public master fields are updated; UUIDs, admissions and all grade rows remain intact.
  const indexRows=rows.map(row=>{
    const s=row.detail.student as JsonObject,flag=String(s.flag??'').trim();
    if(!['1','0',''].includes(flag))return null;
    return {student_code:row.student_code,name:String(s.name??'').trim(),name_kana:String(s.kana??'').trim()||null,
      campus:String(s.campus??'').trim()||null,grade:String(s.grade??'').trim()||null,school_name:String(s.school??'').trim()||null,
      active:flag==='1',enrollment_status:flag==='1'?'active':flag==='0'?'withdrawal_scheduled':'withdrawn',source_updated_at:fetchedAt};
  }).filter((row): row is NonNullable<typeof row> => !!row?.name);
  for(let i=0;i<indexRows.length;i+=50)await pg(query('students',{on_conflict:'student_code'}),{
    method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify(indexRows.slice(i,i+50)),
  });
  for (let i = 0; i < rows.length; i += 50) {
    await pg(query('student_directory_details', { on_conflict: 'student_code' }), {
      method:'POST', headers:{ Prefer:'resolution=merge-duplicates,return=minimal' }, body:JSON.stringify(rows.slice(i, i + 50)),
    });
  }
  EdgeRuntime.waitUntil(importMissingAdmissionDates().catch(error=>console.warn('Admission import pending',String(error))));
  return rows.length;
}

function directoryIndexRows(details: JsonObject[], fetchedAt: string): JsonObject[] {
  if (!Array.isArray(details) || !details.length || details.length > 1000) throw new Error('Invalid directory snapshot');
  const seen = new Set<string>();
  return details.map(item => {
    let row: JsonObject;
    try { row = studentIndexRowFromDirectoryDetail(item, fetchedAt) as JsonObject; }
    catch { return null; }
    const id = String(row.student_code ?? '');
    if (!/^\d{1,10}$/.test(id) || seen.has(id) || item.success !== true || !item.editable || !String(row.name ?? '')) {
      throw new Error('Invalid directory detail');
    }
    seen.add(id);
    return row;
  }).filter((row): row is JsonObject => row !== null);
}

async function previewDirectoryDetails(details: JsonObject[], fetchedAt: string): Promise<JsonObject> {
  const nextRows = directoryIndexRows(details, fetchedAt);
  const currentRows = await pg(query('students', {
    select:'student_code,name,name_kana,campus,grade,school_name,active,enrollment_status', limit:5000,
  })) as JsonObject[];
  return { ...summarizeStudentIndexSync(nextRows, currentRows), skippedInvalid:details.length - nextRows.length } as JsonObject;
}

async function writeDirectorySyncSuccess(count: number, changed: number, skippedInvalid: number): Promise<void> {
  const now = new Date().toISOString();
  const warning = skippedInvalid > 0 ? `B列が 1 / 0 / 空欄 以外の行を ${skippedInvalid}件スキップしました。` : null;
  await pg(query('student_directory_sync_state', { singleton:'eq.true' }), {
    method:'PATCH', headers:{ Prefer:'return=minimal' },
    body:JSON.stringify({
      last_attempt_at:now, last_success_at:now, last_status:warning ? 'warning' : 'success', row_count:count,
      last_change_count:changed, last_error_at:null, last_error_message:warning, interval_minutes:5,
    }),
  });
}

async function syncDirectory(payload: JsonObject): Promise<JsonObject> {
  const state = await pg(query('student_directory_sync_state', { select:'last_success_at,row_count,last_change_count', singleton:'eq.true', limit:1 })) as JsonObject[];
  if (payload.force !== true && state.length && Date.now() - Date.parse(String(state[0].last_success_at ?? '')) < 45000) {
    return { success:true, count:state[0].row_count, applied:state[0].last_change_count, fetchedAt:state[0].last_success_at, source:'mirror', skipped:true };
  }
  const result = await gas('getStudentDirectorySnapshot', { syncSecret:await directorySyncKey() });
  const fetchedAt = String(result.fetchedAt ?? new Date().toISOString());
  const summary = await previewDirectoryDetails(result.details as JsonObject[], fetchedAt);
  const count = await putDirectoryDetails(result.details as JsonObject[], fetchedAt);
  await writeDirectorySyncSuccess(count, Number(summary.changed ?? 0), Number(summary.skippedInvalid ?? 0));
  console.info(JSON.stringify({ event:'student_directory_sync_succeeded', count, changed:Number(summary.changed ?? 0), skippedInvalid:Number(summary.skippedInvalid ?? 0) }));
  return { success:true, count, applied:summary.changed, summary, fetchedAt:result.fetchedAt, source:'master-sheet' };
}

async function getStudentSyncStatus(): Promise<JsonObject> {
  const rows = await pg(query('student_directory_sync_state', {
    select:'last_attempt_at,last_success_at,last_error_at,last_error_message,last_status,interval_minutes,last_change_count,row_count',
    singleton:'eq.true', limit:1,
  })) as JsonObject[];
  return { success:true, status:rows[0] ?? null };
}

async function readDirectoryDetail(payload: JsonObject): Promise<JsonObject> {
  const id = String(payload.studentId ?? '').trim();
  if (!/^\d{1,10}$/.test(id)) throw new ResponseError(400, 'INVALID_STUDENT', 'Invalid student ID');
  const rows = await pg(query('student_directory_details', { select:'detail,source_fetched_at', student_code:`eq.${id}`, limit:1 })) as JsonObject[];
  if (!rows.length) return { success:false, code:'MIRROR_NOT_READY', error:'Directory mirror is not ready' };
  const detail = parseObject(rows[0].detail);
  if (String((detail.student as JsonObject)?.id ?? '') !== id) throw new Error('Directory mirror mismatch');
  const admissions = await pg(query('students', {select:'admission_date,admission_date_text',student_code:`eq.${id}`,limit:1})) as JsonObject[];
  return { ...detail, student:{...parseObject(detail.student),admissionDate:admissions[0]?.admission_date ?? '',admissionDateText:admissions[0]?.admission_date_text ?? ''}, source:'supabase', sourceFetchedAt:rows[0].source_fetched_at };
}

async function saveDirectoryDetail(payload: JsonObject): Promise<JsonObject> {
  const result = await gas('saveStudentDirectory', {
    studentId:payload.studentId, changes:payload.changes,
    systemPortalSessionToken:String(payload.token ?? ''),
  });
  try {
    await putDirectoryDetails([result], String(result.fetchedAt ?? new Date().toISOString()));
    return { ...result, mirrorStatus:'updated' };
  } catch (error) {
    console.error('Directory mirror update after master save failed', String(error));
    return { ...result, mirrorStatus:'pending' };
  }
}

async function directorySyncKey(): Promise<string> {
  return sha256Text('STEP_DIRECTORY_SYNC_V1:' + env('FORESTA_SYNC_SECRET'));
}
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function enableDirectoryAutoSync(payload: JsonObject): Promise<JsonObject> {
  const result = await gas('installStudentDirectoryAutoSync', {
    systemPortalSessionToken: String(payload.token ?? ''),
    syncSecret: await directorySyncKey(),
  });
  return { success:true, intervalMinutes:result.intervalMinutes, installed:result.installed };
}
async function ingestDirectorySnapshot(payload: JsonObject): Promise<JsonObject> {
  const received = String(payload.syncSecret ?? '');
  if (!sameSecret(received, await directorySyncKey())) throw new ResponseError(401, 'SYNC_FORBIDDEN', 'Invalid sync credentials');
  const snapshot = parseObject(payload.snapshot);
  const fetchedAt = String(snapshot.fetchedAt ?? new Date().toISOString());
  const summary = await previewDirectoryDetails(snapshot.details as JsonObject[], fetchedAt);
  const count = await putDirectoryDetails(snapshot.details as JsonObject[], fetchedAt);
  await writeDirectorySyncSuccess(count, Number(summary.changed ?? 0), Number(summary.skippedInvalid ?? 0));
  console.info(JSON.stringify({ event:'student_directory_sync_succeeded', count, changed:Number(summary.changed ?? 0), skippedInvalid:Number(summary.skippedInvalid ?? 0) }));
  return { success:true, count, applied:summary.changed, fetchedAt:snapshot.fetchedAt };
}

async function reportDirectorySyncFailure(payload: JsonObject): Promise<JsonObject> {
  const received = String(payload.syncSecret ?? '');
  if (!sameSecret(received, await directorySyncKey())) throw new ResponseError(401, 'SYNC_FORBIDDEN', 'Invalid sync credentials');
  const code = String(payload.errorCode ?? 'SYNC_FAILED');
  const message = code === 'MASTER_READ_FAILED'
    ? 'Google Sheets の生徒マスタを読み取れませんでした。GASの実行ログと権限を確認してください。'
    : 'Supabaseへの生徒マスタ同期に失敗しました。しばらくしてから再試行してください。';
  const now = new Date().toISOString();
  await pg(query('student_directory_sync_state', { singleton:'eq.true' }), {
    method:'PATCH', headers:{ Prefer:'return=minimal' },
    body:JSON.stringify({ last_attempt_at:now, last_error_at:now, last_status:'error', last_error_message:message }),
  });
  console.warn(JSON.stringify({ event:'student_directory_sync_failed', code }));
  return { success:true };
}

async function dispatch(payload: JsonObject): Promise<JsonObject> {
  switch (payload.action) {
    case 'getEntrySheetData': return readEntryInfo(payload);
    case 'saveEntrySheetInfo': return saveEntryInfo(payload);
    case 'importMissingEntryGrades': return importMissingEntryGrades(payload);
    case 'getStudents': case 'getStudentList': return getStudents(payload);
    case 'syncStudentDirectory': return syncDirectory(payload);
    case 'getStudentSyncStatus': return getStudentSyncStatus();
    case 'enableStudentDirectoryAutoSync': return enableDirectoryAutoSync(payload);
    case 'getStudentDirectoryDetail': return readDirectoryDetail(payload);
    case 'saveStudentDirectory': return saveDirectoryDetail(payload);
    case 'getAllScores': return readScores(payload, true);
    case 'getStudentScores': return readScores(payload, false);
    case 'getStudentGradeProfile': {
      if(!/^\d{1,10}$/.test(String(payload.studentId||'')))throw new ResponseError(400,'STUDENT_REQUIRED','生徒番号が必要です。');
      const [scores,reports,wish,studentRows]=await Promise.all([readScores(payload,false),readReports(payload,false),readWishes(payload,false),pg(query('students',{select:'*',student_code:`eq.${String(payload.studentId)}`,limit:1})) as Promise<JsonObject[]>]);
      return {success:true,student:studentRows[0]?student(studentRows[0]):null,scores:scores.scores,reports:reports.data,wish:wish.wish,admissionDate:scores.admissionDate,admissionDateText:scores.admissionDateText,source:'supabase'};
    }
    case 'getAllReports': return readReports(payload, true);
    case 'getReports': return readReports(payload, false);
    case 'getAllWishes': return readWishes(payload, true);
    case 'getWish': return readWishes(payload, false);
    case 'getSchools': return getSchools();
    case 'getMeetingBootstrap': {
      const [studentsResult, staffResult, memosResult] = await Promise.all([
        getStudents({...payload,limit:1000}), readMeetingStaff(), readMeetingMemos(payload)
      ]);
      if(payload.persistentSession===true)await persistAdminSession(payload);
      return {success:true,students:studentsResult.students,staff:staffResult.staff,staffMembers:staffResult.staffMembers,memos:memosResult.memos,source:'supabase'};
    }
    case 'getMeetingMemos': return readMeetingMemos(payload);
    case 'saveMeetingAttachment': return uploadMeetingFile(payload,{pg,storage:meetingStorage});
    case 'getMeetingAttachment': return openMeetingFile(payload,{pg,storage:meetingStorage});
    case 'getStaffMembers': return readMeetingStaff();
    case 'saveMeetingMemo': return saveMeetingMemo(payload);
    case 'deleteMeetingMemo': return deleteMeetingMemo(payload);
    case 'addStaffMember': return saveMeetingStaff(payload);
    case 'deleteStaffMember': return deleteMeetingStaff(payload);
    case 'addSchool': case 'updateSchool': return saveSchool(payload);
    case 'deleteSchool': return deleteSchool(payload);
    case 'reconcileLegacy': return reconcileLegacy();
    case 'persistAdminSession': return persistAdminSession(payload);
    case 'logoutAdmin': return logoutAdmin(payload);
    case 'saveScore': return saveScore(payload);
    case 'saveReport': return saveReport(payload);
    case 'saveWish': return saveWish(payload);
    case 'saveWishResult': return saveWishResult(payload);
    case 'deleteScore': return remove(payload, 'test_scores', 'test_number', payload.term);
    case 'deleteReport': return remove(payload, 'report_cards', 'term', payload.semester);
    default: throw new ResponseError(400, 'UNSUPPORTED_ACTION', 'Unsupported action');
  }
}

async function enforceCentralPermission(session:JsonObject,payload:JsonObject):Promise<JsonObject|null>{
 const campuses:string[]=[];
 if(payload.studentId){const rows=await pg(query('students',{select:'campus',student_code:`eq.${String(payload.studentId)}`,limit:1})) as JsonObject[];if(rows[0])campuses.push(String(rows[0].campus||''));}
 if(payload.id&&['saveMeetingMemo','deleteMeetingMemo','saveMeetingAttachment','getMeetingAttachment'].includes(String(payload.action))){const rows=await pg(query('meeting_memos',{select:'campus',id:`eq.${String(payload.id)}`,limit:1})) as JsonObject[];if(rows[0])campuses.push(String(rows[0].campus||''));}
 let verdict:Record<string,unknown>|null;
 try{verdict=await checkPermissionBridge(session,payload,async path=>await pg(path),campuses);}catch{throw new ResponseError(503,'PERMISSION_UNAVAILABLE','共通権限を確認できません。時間をおいて再度お試しください。');}
 if(!verdict)return null;
 if(verdict.allowed!==true)throw new ResponseError(403,'CENTRAL_PERMISSION_DENIED',String(verdict.reason||'この操作を行う権限がありません。'));
 if(verdict.level){session.permission_level=String(verdict.level);session.permissionLevel=String(verdict.level);}
 if(verdict.scope&&verdict.scope!=='all'){
  if(campuses.some(x=>!x))throw new ResponseError(403,'CAMPUS_REQUIRED','校舎を確認できないデータは操作できません。');
  payload.campus=String(verdict.scope);
 }
 return verdict as JsonObject;
}

Deno.serve(async request => {
  const preflight = preflightResponse(request);
  if (preflight) return preflight;
  if (request.method !== 'POST') return json({ success: false, code: 'METHOD_NOT_ALLOWED' }, 405);
  let trace: string = crypto.randomUUID();
  let action = '';
  try {
    const payload = await request.json() as JsonObject;
    action = String(payload.action ?? '');
    const requestedTrace = String(payload.requestTrace || '');
    if (/^[a-zA-Z0-9-]{8,64}$/.test(requestedTrace)) trace = requestedTrace;
    if(/^[a-zA-Z0-9-]{8,64}$/.test(trace))console.info(JSON.stringify({event:'request_received',trace,action}));
    if (action === 'staffLogin') return json(await loginStaff(payload));
    if (action === 'ingestStudentDirectory') return json(await ingestDirectorySnapshot(payload));
    if (action === 'reportStudentDirectorySyncFailure') return json(await reportDirectorySyncFailure(payload));
    if (!ADMIN_ACTIONS.has(action) && action !== 'verifyStaffSession') throw new ResponseError(400, 'UNSUPPORTED_ACTION', 'Unsupported action');
    const session = await verifyAdmin(payload.token);
    if(/^[a-zA-Z0-9-]{8,64}$/.test(trace))console.info(JSON.stringify({event:'session_checked',trace,action}));
    const centralVerdict=await enforceCentralPermission(session, payload);
    if(/^[a-zA-Z0-9-]{8,64}$/.test(trace))console.info(JSON.stringify({event:'permission_checked',trace,action}));
    requireActionPermission(session, payload.token, action, centralVerdict);
    if (action === 'verifyStaffSession') return json({ success: true,
      code: session.staff_code ?? session.code,
      permissionLevel: session.permission_level ?? session.permissionLevel,
    });
    if (action === 'verifyStudentDirectoryMasterEdit') return json({ success: true,
      code: session.staff_code ?? session.code,
      permissionLevel: session.permission_level ?? session.permissionLevel,
      permissionKey:'student-directory.master-edit',
      requiredLevel:centralVerdict?.requiredLevel ?? 4,
      source:centralVerdict?.evaluatedPermissionKey==='student-directory.master-edit'?'permission-center':'legacy-default',
    });
    EdgeRuntime.waitUntil(retryFailedMirrors().catch(error => console.error('Mirror retry failed', error)));
    if (WRITE_ACTIONS.has(action) && !String(payload.mutationId ?? '').trim()) throw new ResponseError(400, 'MUTATION_ID_REQUIRED', 'mutationId is required');
    const result=await dispatch(payload);
    if(/^[a-zA-Z0-9-]{8,64}$/.test(trace))console.info(JSON.stringify({event:'request_completed',trace,action}));
    return json(result);
  } catch (error) {
    if (error instanceof Error && 'meetingFileStatus' in error) return json({success:false,error:error.message},Number(error.meetingFileStatus));
    if (error instanceof ResponseError) {
      console.warn(JSON.stringify({ event:'request_rejected', trace, action, code:error.code, status:error.status, message:error.message }));
      return json({ success: false, code: error.code, error: error.message, trace }, error.status);
    }
    if (error instanceof DatabaseRequestError) {
      console.error(JSON.stringify({ event:'database_request_failed', trace, action, status:error.status,
        databaseCode:String(error.body.code ?? ''), message:String(error.body.message ?? ''),
        details:error.body.details ?? null, hint:error.body.hint ?? null }));
      return json({ success: false, code: 'DATABASE_ERROR', error: `保存先データベースでエラーが発生しました。参照ID: ${trace}`, trace }, 500);
    }
    console.error(JSON.stringify({ event:'request_failed', trace, action,
      name:error instanceof Error ? error.name : typeof error,
      message:error instanceof Error ? error.message : String(error) }));
    return json({ success: false, code: 'INTERNAL_ERROR', error: `保存処理で予期しないエラーが発生しました。参照ID: ${trace}`, trace }, 500);
  }
});


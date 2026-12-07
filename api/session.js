import {MEMBERSHIP_PLANS,validatedMembership,requiresMembership,membershipDeadline} from "../lib/membership.js";
import supportHandler from '../lib/support-handler.js';
import {issueRecordPermit,saveClassRecord,verifyRecordTransfer,resumeClassRecord} from '../lib/class-record.js';
import { issueClassroomPass, verifyClassroomPass, exchangeRecordPass, verifyRecordSession } from "../lib/classroom-pass.js";
import {verifyScienceHandoff,allowScienceHandoffVerification,SCIENCE_HANDOFF_MAX_REQUEST} from '../lib/science-handoff.js';
import { serveStudentPage } from "../lib/student-page.js";
import { getCourse } from "./courses.js";
import { BOARD_CATALOG } from "../whiteboard/board-catalog.js";
import { randomUUID } from "node:crypto";
import { SCIENCE_VARIANT_PREFIX } from "../lib/suneung-science-variants.js";
import { createScienceLessonEngine } from "../lib/suneung-science-bank.js";
import { isGuardedSuneungScienceCourse } from "../lib/suneung-science-safety.js";
import {
  assertStudentAccess,
  studentRegistration,
  clearStudentSession,
  isBlockedStudentId,
  readStudentSession,
  isActiveCourseRun,
  requireStudentSession,
  setStudentSession
} from "../lib/student-session.js";

function scienceRunHistory(student) {
  return [...new Set([...(student.scienceRunHistory || []), isGuardedSuneungScienceCourse(student.courseId) ? student.courseRunId : ""])]
    .filter(id => typeof id === "string" && id.startsWith(SCIENCE_VARIANT_PREFIX) && id.length <= 80).slice(-20);
}

function newCourseRunId(courseId, student) {
  if (getCourse(courseId)?.ged) return `ged-v3:${randomUUID()}`;
  if (!isGuardedSuneungScienceCourse(courseId)) return randomUUID();
  const openingSignature = seed => {
    const first = createScienceLessonEngine(seed, courseId).questions[0];
    // Reordering the choices does not make a repeated question new.
    return first.stem;
  };
  const recentOpenings = new Set(scienceRunHistory(student).map(openingSignature));
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const seed = SCIENCE_VARIANT_PREFIX + randomUUID();
    if (!recentOpenings.has(openingSignature(seed))) return seed;
  }
  throw new Error("새 문제를 준비하지 못했습니다. 잠시 후 새 수업을 다시 눌러 주세요.");
}
const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbz6LIvJEhy9KXQbpTghGRaAXtjL03HltJF7Lb4leU6v_q0bkoBsjMkhN-Q8laeT27zDdQ/exec";

function sendJson(response, status, payload) {
  response.status(status).setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(payload));
}

function getBody(request) {
  if (request.body && typeof request.body === "object") return request.body;
  try {
    return JSON.parse(String(request.body || "{}"));
  } catch (_) {
    return {};
  }
}

function decodeHtmlEntities(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function decodeJavaScriptHexEscapes(value) {
  return String(value || "").replace(/\\x([0-9a-f]{2})/gi, (_, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );
}

function extractUserHtml(wrapper) {
  const body = String(wrapper || "");
  // Apps Script places its page configuration in the first JavaScript string
  // passed to goog.script.init(). Decode that outer string before parsing the
  // configuration JSON. Decoding \x22 globally first turns HTML attributes
  // into quotes and can make a userHtml regex stop in the middle of the page.
  const match = body.match(/goog\.script\.init\s*\(\s*("(?:\\.|[^"\\])*")/);
  if (!match) return decodeHtmlEntities(body);
  try {
    const literal = match[1].replace(/\\x([0-9a-f]{2})/gi, "\\u00$1");
    const configText = JSON.parse(literal);
    const config = JSON.parse(configText);
    if (typeof config?.userHtml === "string") {
      return decodeHtmlEntities(config.userHtml);
    }
  } catch (_) {
    // The caller's strict login/tracking validation rejects malformed wrappers.
  }
  return decodeHtmlEntities(body);
}

function plainMessage(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

async function requestSheet(params) {
  const url = new URL(APPS_SCRIPT_URL);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  });
  const result = await fetch(url, {
    redirect: "follow",
    headers: { Accept: "text/html,application/xhtml+xml" }
  });
  const body = await result.text();
  if (!result.ok) throw new Error("학생관리 시트 연결이 잠시 원활하지 않습니다.");
  const html = extractUserHtml(body);
  return {
    html: `${html}\n${decodeJavaScriptHexEscapes(body)}`,
    message: plainMessage(html)
  };
}

function findLoginRedirect(html, expectedId) {
  const normalized = decodeHtmlEntities(decodeJavaScriptHexEscapes(html))
    .replace(/\\u003d/gi, "=")
    .replace(/\\u0026/gi, "&")
    .replace(/\\+\//g, "/");
  const match = normalized.match(/https:\/\/gem-ai-middle-high\.vercel\.app\/class\.html\?[^"'<>\\\s]+/i);
  if (!match) return null;
  try {
    const target = new URL(decodeHtmlEntities(match[0]));
    const id = String(target.searchParams.get("id") || "").toUpperCase();
    const name = String(target.searchParams.get("name") || "학생").trim();
    const session = String(target.searchParams.get("session") || "").trim();
    if (id !== expectedId || !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(session)) return null;
    let membership = null;
    try { membership = validatedMembership(id, JSON.parse(target.searchParams.get("membership"))); } catch {}
    if (requiresMembership(id) && !membership) return null;
    if (membershipDeadline(membership) <= Date.now()/1000) return null;
    return { id, name, session, ...(membership ? {membership} : {}) };
  } catch (_) {
    return null;
  }
}

async function loginStudent(rawId) {
  const id = String(rawId || "").trim().toUpperCase().replace(/^([A-Z])-([0-9]{6})$/, "$1$2");
  if (!/^[A-Z][0-9]{6}$/.test(id)) {
    const error = new Error("학생 ID 형식을 확인해 주세요. 예: T260123");
    error.status = 400;
    throw error;
  }
  if (isBlockedStudentId(id)) {
    const error = new Error("사용이 종료된 학생 ID입니다. 본인에게 발급된 학생 ID로 입장해 주세요.");
    error.status = 403;
    throw error;
  }
  const result = await requestSheet({ action: "login", id });
  const student = findLoginRedirect(result.html, id);
  if (!student) {
    const error = new Error(/등록|학생|ID/i.test(result.message)
      ? result.message
      : "등록되지 않은 학생 ID입니다. 담당 선생님에게 확인해 주세요.");
    error.status = 401;
    throw error;
  }
  return student;
}

// Registration uses the same deployed student manager as login. Never accept
// a paid/regular registration type from this public trial entry point.
export function parseRegistrationResponse(body) {
  const html = extractUserHtml(body);
  const match = html.match(/window\.top\.postMessage\(\s*(\{[\s\S]*?\})\s*,\s*["']\*["']/);
  if (!match) throw new Error("등록 응답을 확인하지 못했습니다.");
  return JSON.parse(match[1]);
}

async function registerStudent(body, member = false) {
  const name = String(body.name || "").trim();
  const grade = String(body.grade || "").trim();
  const grades = [
    ...Array.from({ length: 6 }, (_, i) => `초등학교 ${i + 1}학년`),
    ...Array.from({ length: 3 }, (_, i) => `중학교 ${i + 1}학년`),
    ...Array.from({ length: 3 }, (_, i) => `고등학교 ${i + 1}학년`),
    ...Array.from({ length: 12 }, (_, i) => `Grade ${i + 1}`),
    "CP", "CE1", "CE2", "CM1", "CM2", "6e", "5e", "4e", "3e", "Seconde", "Première", "Terminale"
  ];
  if (!name || name.length > 40 || /^[=+@-]/.test(name) || /[<>\x00-\x1f]/.test(name) || !grades.includes(grade)) {
    const error = new Error("이름(40자 이내)과 학년을 확인해 주세요.");
    error.status = 400;
    throw error;
  }
  const plan = member ? String(body.plan || '') : 'trial';
  const definition = MEMBERSHIP_PLANS[plan];
  const requestKey = String(body.requestKey || '');
  if (!member && requestKey && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(requestKey)) {
    const error = new Error('체험 신청을 확인하지 못했습니다. 담당 선생님에게 문의해 주세요.'); error.status = 400; throw error;
  }
  const amount = member ? Number(body.amount) : 0;
  if (member && (!['month1','month2','month3','lifetime'].includes(plan) || body.pledgeConfirmed !== true || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(requestKey) || !Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000 || (definition.amount !== null && amount !== definition.amount))) {
    const error = new Error('후원 약정과 회원 구분을 확인해 주세요.'); error.status = 400; throw error;
  }
  // A lost response may already have saved a row. The dedicated trial page
  // keeps the same request key; the existing Sheet script returns the same ID.
  // Legacy registrations without a key must still never be blindly retried.
  let result;
  try {
    const response = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name, grade, registrationType: "체험", ...(requestKey ? {requestKey} : {}), ...(member ? {plan,amount:String(amount),pledgeConfirmed:"true"} : {}) }).toString(),
      redirect: "follow",
      signal: AbortSignal.timeout(45000)
    });
    if (!response.ok) throw new Error("upstream response");
    result = parseRegistrationResponse(await response.text());
  } catch (_) {
    const error = new Error("등록 처리 결과를 확인 중입니다. 중복 발급을 피하려면 다시 등록하지 말고 담당 선생님에게 이름과 학년으로 ID를 확인해 주세요.");
    error.status = 502;
    error.registrationUncertain = true;
    throw error;
  }
  if (result.success !== true || !new RegExp(`^${definition.prefix}[0-9]{6}$`).test(String(result.studentId || "")) || result.name !== name || result.grade !== grade) {
    const error = new Error("등록 결과를 확인하지 못했습니다. 담당 선생님에게 이름과 학년으로 ID를 확인해 주세요.");
    error.status = 502;
    error.registrationUncertain = true;
    throw error;
  }
  const membership = validatedMembership(result.studentId, result.membership);
  if (!membership || membership.plan !== plan) {
    const error = new Error('이용 기간을 확인하지 못했습니다. 선교사무실에 발급 결과를 확인해 주세요.'); error.status=502; error.registrationUncertain=true; throw error;
  }
  return { id: result.studentId, name, grade, membership, ...studentRegistration(result.studentId) };
}

function courseLevel(course) {
  const match = course.title.match(/Lv\.(\d+)/i);
  return match ? `Lv.${match[1]}` : course.grade;
}

function requireCourse(courseId) {
  const normalizedCourseId = String(courseId || "");
  const course = getCourse(normalizedCourseId);
  if (!course) {
    const error = new Error("올바른 과목을 선택해 주세요.");
    error.status = 400;
    throw error;
  }
  return { courseId: normalizedCourseId, course };
}

// Additional worksheet classrooms may use the signed record path without
// becoming courses supported by the legacy chat/generation engine.
const boardRecordCourses = new Map(BOARD_CATALOG.map(course => [course.id, course]));
function recordCourse(courseId) {
  return getCourse(courseId) || boardRecordCourses.get(courseId) || null;
}
function requireRecordCourse(courseId) {
  const normalizedCourseId = String(courseId || "");
  const course = recordCourse(normalizedCourseId);
  if (!course) {
    const error = new Error("올바른 과목을 선택해 주세요.");
    error.status = 400;
    throw error;
  }
  return { courseId: normalizedCourseId, course };
}

export function isPositiveTrackingResponse(result, action) {
  const expectedAction = action === "start" || action === "end" ? action : "";
  if (!expectedAction) return false;

  const message = String(result?.message || "").normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!message || /찾을\s*수\s*없|할\s*수\s*없|유효하지|실패|오류|거부|않|못|아니|불가|미완료|보류|대기\s*중|unauthori[sz]ed|forbidden|error|fail|\b(?:not|never|incomplete|pending|unable|cannot)\b/i.test(message)) {
    return false;
  }

  try {
    const payload = JSON.parse(message);
    const responseAction = String(payload?.action || expectedAction).toLowerCase();
    if (payload?.success === true && responseAction === expectedAction) return true;
  } catch (_) {
    // The deployed Apps Script currently returns an HTML user message. JSON is
    // supported as an explicit future contract, but arbitrary HTML is not.
  }

  const actionWord = expectedAction === "start" ? "시작|입장" : "종료|퇴실";
  const englishAction = expectedAction === "start" ? "start(?:ed)?" : "end(?:ed)?|finish(?:ed)?";
  const koreanAction = new RegExp(`(?:수업|학습).{0,24}(?:${actionWord})|(?:${actionWord}).{0,24}(?:수업|학습)`);
  const koreanCompletedAction = new RegExp(`(?:수업|학습)(?:을|이|가)?\\s*(?:정상적으로\\s*)?(?:${actionWord})(?:했습니다|하였습니다|되었습니다|됐습니다)`);
  const koreanSuccess = /성공(?:했습니다)?|완료(?:되었습니다|됐습니다|했습니다|하였습니다)|(?:기록|저장|처리)(?:되었습니다|됐습니다|했습니다|하였습니다)|되었습니다|됐습니다/;
  const englishSuccess = new RegExp(`(?:${englishAction}).{0,32}(?:success|complete|saved|recorded|ok)|(?:success|complete|saved|recorded|ok).{0,32}(?:${englishAction})`, "i");
  return koreanCompletedAction.test(message)
    || (koreanAction.test(message) && koreanSuccess.test(message))
    || englishSuccess.test(message);
}

function assertPositiveTrackingResponse(result, action) {
  if (isPositiveTrackingResponse(result, action)) return;
  const error = new Error(action === "start"
    ? "수업 시작 기록을 저장하지 못했습니다. 다시 입장해 주세요."
    : "수업 종료 기록을 저장하지 못했습니다.");
  error.status = 502;
  throw error;
}

async function trackStart(student, courseId, validatedCourse = null) {
  const course = validatedCourse || requireRecordCourse(courseId).course;
  const result = await requestSheet({
    action: "start",
    session: student.session,
    sessionId: student.session,
    subject: course.subject,
    course: course.subject,
    level: courseLevel(course),
    grade: course.grade
  });
  assertPositiveTrackingResponse(result, "start");
  return { course, message: result.message };
}

async function trackEnd(student) {
  if (!student?.session) return { message: "" };
  requireRecordCourse(student.courseId);
  const result = await requestSheet({
    action: "end",
    session: student.session,
    sessionId: student.session
  });
  assertPositiveTrackingResponse(result, "end");
  return result;
}

async function createFreshCourseSession(student, courseId, course) {
  const courseRunId = newCourseRunId(courseId, student);
  if (student.courseId && !student.endedAt) {
    // Closing a previous page may already have ended this sheet row. Starting
    // the new page must still succeed if that best-effort end was duplicated.
    await trackEnd(student).catch((error) => {
      console.warn("Previous course tracking end could not be confirmed", error.message);
    });
  }
  const fresh = await loginStudent(student.id);
  const tracking = await trackStart(fresh, courseId, course);
  return {
    ...fresh,
    // loginStudent refreshes the sheet row, not the user's authentication.
    // Keep the signed cookie's original login boundary across course runs.
    authenticatedAt: student.authenticatedAt ?? student.iat,
    courseId,
    courseRunId,
    scienceRunHistory: scienceRunHistory(student),
    startedAt: new Date().toISOString(),
    endedAt: null,
    trackingMessage: tracking.message
  };
}

export default async function handler(request, response) {
  if (request.query?.support === 'gem-support-v1') return supportHandler(request, response);
  if ((request.method === "GET" || request.method === "HEAD") && request.query?.page !== undefined) {
    return serveStudentPage(request, response);
  }
  if (request.method === "GET") {
    const student = await requireStudentSession(request,response);
    if (!student) return;
    return sendJson(response, 200, {
      authenticated: true,
      student: { id: student.id, name: student.name, ...studentRegistration(student.id), ...(student.membership ? {membership:student.membership} : {}) },
      courseId: student.courseId || null,
      startedAt: student.startedAt || null,
      endedAt: student.endedAt || null
    });
  }

  if (request.method !== "POST") {
    response.setHeader("Allow", "GET, POST");
    return sendJson(response, 405, { error: "GET 또는 POST 요청만 사용할 수 있습니다." });
  }

  const body = getBody(request);
  const action = String(body.action || "login");

  try {
    if (action === 'verify-science-handoff') {
      if (!allowScienceHandoffVerification(request)) return sendJson(response,429,{error:'too_many_requests'});
      if (!/^application\/json(?:\s*;|$)/i.test(String(request.headers?.['content-type']||''))) return sendJson(response,415,{error:'invalid_content_type'});
      let bytes;try{bytes=Buffer.byteLength(JSON.stringify(body));}catch{return sendJson(response,400,{error:'invalid_handoff_request'});}
      if (bytes>SCIENCE_HANDOFF_MAX_REQUEST) return sendJson(response,413,{error:'request_too_large'});
      const verified=verifyScienceHandoff(body.ticket,body.handoffToken,body.audience);
      if (!verified) return sendJson(response,401,{error:'invalid_science_handoff'});
      await assertStudentAccess(verified.pass);
      return sendJson(response,200,verified);
    }
    if (action === "verify-class-record") {
      const valid=verifyRecordTransfer(body.ticket,body.record);
      return sendJson(response, valid?200:401, {valid});
    }
    if (action === "exchange-record-pass") {
      const checked=verifyClassroomPass(body.ticket,body.audience);
      if (checked) await assertStudentAccess(checked);
      const token=exchangeRecordPass(body.ticket,body.audience);
      return sendJson(response,token?200:401,token?{token}:{error:'Invalid entry'});
    }
    if (action === "verify-record-session") {
      const session=verifyRecordSession(body.token);
      if (session) await assertStudentAccess(session);
      return sendJson(response,session?200:401,session?{session}:{error:'Invalid session'});
    }
    if (action === "verify-classroom-pass") {
      const pass = verifyClassroomPass(body.ticket, body.audience);
      if (pass) await assertStudentAccess(pass);
      return sendJson(response, pass ? 200 : 401, pass ? {success:true, pass} : {error:"Invalid entry pass"});
    }

    if (action === "register" || action === "register-membership") {
      const student = await registerStudent(body, action === "register-membership");
      return sendJson(response, 200, { success: true, student });
    }

    if (action === "login") {
      const student = await loginStudent(body.studentId);
      if (!setStudentSession(response, student)) {
        return sendJson(response, 503, { error: "로그인 보안 설정을 준비하지 못했습니다." });
      }
      return sendJson(response, 200, {
        success: true,
        student: { id: student.id, name: student.name, ...studentRegistration(student.id), ...(student.membership ? {membership:student.membership} : {}) },
        redirect: "/class.html"
      });
    }

    const student = await requireStudentSession(request, response);
    if (!student) return;

    if (action === "resume-class-record") {
      const record=await resumeClassRecord(student,body.id);
      const {courseId,course}=requireRecordCourse(record.course);
      const active=await createFreshCourseSession(student,courseId,course);
      if(course.suneung||course.ged)active.courseRunId=record.id;
      setStudentSession(response,active);
      return sendJson(response,200,{success:true,courseId,courseRunId:active.courseRunId,recordPermit:issueRecordPermit({...active,courseRunId:record.id,startedAt:record.started,recordLease:record.lease}),record});
    }
    if (action === "save-class-record") {
      return sendJson(response,200,await saveClassRecord(student,body));
    }
    if (action === "classroom-pass") {
      return sendJson(response, 200, {ticket:issueClassroomPass(student, body.classroom)});
    }

    if (action === "start") {
      // Resolve the requested course before ending or starting any sheet row.
      // A stale/removed/forged course ID must never cause persistence changes.
      const { courseId, course } = requireRecordCourse(body.courseId);
      let active = student;
      let trackingMessage = "";
      // Every learning-page load starts a fresh tracked row. This also avoids
      // reusing a row that a pagehide beacon has just ended without changing
      // the browser cookie.
      if (student.courseId || student.endedAt) {
        active = await createFreshCourseSession(student, courseId, course);
        trackingMessage = active.trackingMessage;
      } else if (!student.courseId || !student.startedAt) {
        const courseRunId = newCourseRunId(courseId, student);
        const tracking = await trackStart(student, courseId, course);
        trackingMessage = tracking.message;
        active = {
          ...student,
          courseId,
          courseRunId,
          scienceRunHistory: scienceRunHistory(student),
          startedAt: new Date().toISOString(),
          endedAt: null
        };
      }
      setStudentSession(response, active);
      return sendJson(response, 200, {
        success: true,
        courseId: active.courseId,
        courseRunId: active.courseRunId,
        recordPermit: issueRecordPermit(active),
        startedAt: active.startedAt,
        trackingMessage
      });
    }

    if (action === "restart") {
      const { courseId, course } = requireCourse(body.courseId || student.courseId);
      const active = await createFreshCourseSession(student, courseId, course);
      setStudentSession(response, active);
      return sendJson(response, 200, {
        success: true,
        courseId: active.courseId,
        courseRunId: active.courseRunId,
        recordPermit: issueRecordPermit(active),
        startedAt: active.startedAt,
        trackingMessage: active.trackingMessage
      });
    }

    if (action === "end" || action === "end-on-exit") {
      const courseId = String(body.courseId || "");
      const courseRunId = String(body.courseRunId || "");
      requireRecordCourse(courseId);
      if (!isActiveCourseRun(student, courseId, courseRunId)) {
        if (action === "end-on-exit") {
          return sendJson(response, 200, { success: true, ignored: true });
        }
        return sendJson(response, 409, {
          error: "현재 수업과 종료 요청이 일치하지 않습니다."
        });
      }
      if (!student.endedAt) await trackEnd(student);
      const endedAt = student.endedAt || new Date().toISOString();
      // A pagehide response can arrive after the next page has already issued
      // a fresh active cookie. Never let that late response overwrite it.
      if (action === "end") setStudentSession(response, { ...student, endedAt });
      return sendJson(response, 200, { success: true, endedAt });
    }

    if (action === "logout") {
      if (student.courseId && recordCourse(student.courseId) && !student.endedAt) {
        await trackEnd(student).catch(() => null);
      }
      clearStudentSession(response);
      return sendJson(response, 200, { success: true });
    }

    return sendJson(response, 400, { error: "올바른 세션 작업을 선택해 주세요." });
  } catch (error) {
    console.error("GEM student session error", action, error.message);
    return sendJson(response, error.status || 502, {
      error: error.message || "학생관리 연결 중 문제가 발생했습니다.",
      ...(error.registrationUncertain ? { registrationUncertain: true } : {})
    });
  }
}

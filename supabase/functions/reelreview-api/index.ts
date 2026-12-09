import { createClient } from "npm:@supabase/supabase-js@2.95.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const BUCKET = "reelreview-videos";
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
]);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

class ApiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

async function syncProjectFeedbackStatus(admin: any, projectId: string) {
  const { count, error: countError } = await admin.from("comments")
    .select("id", { count: "exact", head: true })
    .eq("project_id", projectId)
    .neq("status", "done");
  if (countError) throw new ApiError("Не удалось проверить незавершённые правки", 500);
  const { data: project, error: projectError } = await admin.from("projects")
    .select("status")
    .eq("id", projectId)
    .maybeSingle();
  if (projectError || !project) throw new ApiError("Не удалось обновить статус проекта", 500);
  let nextStatus: string | null = null;
  if ((count ?? 0) > 0) nextStatus = "changes";
  else if (project.status === "changes" || project.status === "needs_changes" || project.status === "revision") nextStatus = "review";
  if (nextStatus && nextStatus !== project.status) {
    const { error } = await admin.from("projects").update({ status: nextStatus }).eq("id", projectId);
    if (error) throw new ApiError("Не удалось обновить статус проекта", 500);
  }
  return nextStatus ?? project.status;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function defaultKeyFromEnv(variable: string): string {
  const raw = Deno.env.get(variable);
  if (!raw) return "";
  try {
    const values = JSON.parse(raw);
    return typeof values.default === "string" ? values.default : "";
  } catch {
    return "";
  }
}

function getAdminClient() {
  const secretKey =
    defaultKeyFromEnv("SUPABASE_SECRET_KEYS") ||
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
    "";
  if (!SUPABASE_URL || !secretKey) {
    throw new ApiError("Сервер Supabase не настроен", 500);
  }
  return createClient(SUPABASE_URL, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function requireUser(req: Request) {
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) throw new ApiError("Требуется авторизация", 401);

  const publishableKey =
    defaultKeyFromEnv("SUPABASE_PUBLISHABLE_KEYS") ||
    Deno.env.get("SUPABASE_ANON_KEY") ||
    "";
  if (!publishableKey) throw new ApiError("Ключ Supabase не настроен", 500);

  const client = createClient(SUPABASE_URL, publishableKey, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getUser(jwt);
  if (error || !data.user) throw new ApiError("Недействительная сессия", 401);
  return data.user;
}

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ownerProject(admin: ReturnType<typeof createClient>, projectId: string, userId: string) {
  const { data, error } = await admin
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .eq("owner_id", userId)
    .maybeSingle();
  if (error || !data) throw new ApiError("Проект не найден или нет доступа", 404);
  return data;
}

async function getActiveLink(admin: ReturnType<typeof createClient>, token: string) {
  if (typeof token !== "string" || token.length !== 64 || !/^[a-f0-9]{64}$/i.test(token)) {
    throw new ApiError("Ссылка недействительна или истекла", 404);
  }
  const tokenHash = await sha256(token);
  const { data, error } = await admin
    .from("share_links")
    .select("id, project_id, role, can_comment, can_upload, can_approve, expires_at, revoked_at, label")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error || !data || data.revoked_at) {
    throw new ApiError("Ссылка недействительна или истекла", 404);
  }
  if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) {
    throw new ApiError("Срок действия ссылки истёк", 410);
  }
  await admin.from("share_links").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return data;
}

async function getReview(admin: ReturnType<typeof createClient>, link: Record<string, any>) {
  const { data: project, error: projectError } = await admin
    .from("projects")
    .select("id, name, client_name, status")
    .eq("id", link.project_id)
    .single();
  if (projectError || !project) throw new ApiError("Проект не найден", 404);

  const [{ data: versions, error: versionsError }, { data: comments, error: commentsError }] = await Promise.all([
    admin.from("video_versions")
      .select("id, version_number, duration_seconds, storage_path, created_at")
      .eq("project_id", link.project_id)
      .order("version_number", { ascending: false }),
    admin.from("comments")
      .select("id, video_version_id, time_seconds, body, author_name, status, audio_path, screenshot_path, annotation_data, created_at")
      .eq("project_id", link.project_id)
      .order("time_seconds", { ascending: true }),
  ]);
  if (versionsError || commentsError) throw new ApiError("Не удалось загрузить проект", 500);

  const safeVersions = await Promise.all((versions ?? []).map(async (version) => {
    const { data } = await admin.storage.from(BUCKET).createSignedUrl(version.storage_path, 600);
    return {
      id: version.id,
      version_number: version.version_number,
      duration_seconds: version.duration_seconds,
      created_at: version.created_at,
      video_url: data?.signedUrl ?? null,
    };
  }));

  const safeComments = await Promise.all((comments ?? []).map(async (comment) => {
    let audio_url: string | null = null;
    let screenshot_url: string | null = null;
    if (comment.audio_path) {
      const { data } = await admin.storage.from(BUCKET).createSignedUrl(comment.audio_path, 600);
      audio_url = data?.signedUrl ?? null;
    }
    if (comment.screenshot_path) {
      const { data } = await admin.storage.from(BUCKET).createSignedUrl(comment.screenshot_path, 600);
      screenshot_url = data?.signedUrl ?? null;
    }
    return { ...comment, audio_url, screenshot_url };
  }));

  return {
    project,
    permissions: {
      role: link.role,
      can_comment: link.can_comment,
      can_upload: link.can_upload,
      can_approve: link.can_approve,
    },
    versions: safeVersions,
    comments: safeComments,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Метод не поддерживается" }, 405);

  try {
    const body = await req.json();
    if (!body || typeof body.action !== "string") throw new ApiError("Не указано действие");
    const admin = getAdminClient();

    if (body.action === "create_link") {
      const user = await requireUser(req);
      const projectId = String(body.project_id ?? "");
      await ownerProject(admin, projectId, user.id);

      const role = body.role === "contractor" ? "contractor" : "client";
      const canUpload = role === "contractor" && body.can_upload === true;
      const canApprove = role === "client" && body.can_approve === true;
      const expiresInHours = Number(body.expires_in_hours ?? 168);
      if (!Number.isFinite(expiresInHours) || expiresInHours < 1 || expiresInHours > 720) {
        throw new ApiError("Срок ссылки должен быть от 1 до 720 часов");
      }

      const token = randomToken();
      const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000).toISOString();
      const { data, error } = await admin.from("share_links").insert({
        project_id: projectId,
        token_hash: await sha256(token),
        role,
        can_comment: body.can_comment !== false,
        can_upload: canUpload,
        can_approve: canApprove,
        label: typeof body.label === "string" ? body.label.slice(0, 80) : null,
        expires_at: expiresAt,
        created_by: user.id,
      }).select("id, expires_at").single();

      if (error || !data) throw new ApiError("Не удалось создать ссылку", 500);
      const origin = req.headers.get("origin");
      let shareUrl: string | null = null;
      if (origin) {
        try {
          const url = new URL("/", origin);
          url.searchParams.set("share", token);
          shareUrl = url.toString();
        } catch { /* origin may be absent or invalid */ }
      }
      return json({ id: data.id, token, share_url: shareUrl, expires_at: data.expires_at });
    }

    if (body.action === "revoke_link") {
      const user = await requireUser(req);
      const linkId = String(body.link_id ?? "");
      const { data: link, error: linkError } = await admin
        .from("share_links").select("id, project_id").eq("id", linkId).maybeSingle();
      if (linkError || !link) throw new ApiError("Ссылка не найдена", 404);
      await ownerProject(admin, link.project_id, user.id);
      const { error } = await admin.from("share_links")
        .update({ revoked_at: new Date().toISOString() }).eq("id", linkId);
      if (error) throw new ApiError("Не удалось отозвать ссылку", 500);
      return json({ revoked: true });
    }


    if (body.action === "owner_review" || body.action === "update_comment_status" || body.action === "create_owner_upload_url" || body.action === "register_owner_version") {
      const user = await requireUser(req);
      const projectId = String(body.project_id ?? "");
      await ownerProject(admin, projectId, user.id);

      if (body.action === "update_comment_status") {
        const commentId = String(body.comment_id ?? "");
        const status = String(body.status ?? "");
        if (!["open", "in_progress", "done"].includes(status)) throw new ApiError("Некорректный статус комментария");
        const { data, error } = await admin.from("comments")
          .update({ status })
          .eq("id", commentId)
          .eq("project_id", projectId)
          .select("id, status")
          .maybeSingle();
        if (error || !data) throw new ApiError("Не удалось обновить статус комментария", 404);
        const projectStatus = await syncProjectFeedbackStatus(admin, projectId);
        return json({ comment: data, project_status: projectStatus });
      }

      if (body.action === "owner_review") {
        const { error: viewedError } = await admin.from("projects")
          .update({ owner_last_viewed_at: new Date().toISOString() })
          .eq("id", projectId);
        if (viewedError) throw new ApiError("Не удалось обновить отметку просмотра правок", 500);
        const commentOffset = Math.max(0, Math.min(1000000, Number(body.offset) || 0));
        const commentLimit = 10;
        const [{ data: versions, error: versionsError }, { data: comments, error: commentsError, count: commentsCount }] = await Promise.all([
          admin.from("video_versions").select("id, version_number, duration_seconds, created_at").eq("project_id", projectId).order("version_number", { ascending: false }),
          admin.from("comments").select("id, video_version_id, time_seconds, body, author_name, status, audio_path, screenshot_path, annotation_data, created_at", { count: "exact" }).eq("project_id", projectId).order("created_at", { ascending: false }).range(commentOffset, commentOffset + commentLimit - 1),
        ]);
        if (versionsError || commentsError) throw new ApiError("Не удалось загрузить данные проекта", 500);
        const safeComments = await Promise.all((comments ?? []).map(async (comment) => {
          let audio_url: string | null = null;
          let screenshot_url: string | null = null;
          if (comment.audio_path) {
            const { data } = await admin.storage.from(BUCKET).createSignedUrl(comment.audio_path, 600);
            audio_url = data?.signedUrl ?? null;
          }
          if (comment.screenshot_path) {
            const { data } = await admin.storage.from(BUCKET).createSignedUrl(comment.screenshot_path, 600);
            screenshot_url = data?.signedUrl ?? null;
          }
          return { ...comment, audio_url, screenshot_url };
        }));
        return json({ versions: versions ?? [], comments: safeComments, comments_count: commentsCount ?? 0, comments_offset: commentOffset, comments_limit: commentLimit });
      }

      if (body.action === "create_owner_upload_url") {
        const fileName = typeof body.file_name === "string" ? body.file_name : "";
        const contentType = typeof body.content_type === "string" ? body.content_type : "";
        const sizeBytes = Number(body.size_bytes);
        if (!fileName || fileName.length > 180 || !Number.isFinite(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_FILE_SIZE) {
          throw new ApiError("Файл должен быть не более 50 МиБ");
        }
        if (!ALLOWED_TYPES.has(contentType)) throw new ApiError("Формат видео не поддерживается");
        const safeName = fileName.normalize("NFKC").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(-100);
        const path = `${projectId}/${crypto.randomUUID()}-${safeName}`;
        const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
        if (error || !data) throw new ApiError("Не удалось подготовить загрузку", 500);
        return json({ path, upload_token: data.token });
      }

      if (body.action === "register_owner_version") {
        const path = String(body.path ?? "");
        if (!path.startsWith(`${projectId}/`) || path.length > 240) throw new ApiError("Некорректный путь файла");
        const fileName = path.split("/").at(-1) ?? "";
        const { data: files, error: listError } = await admin.storage.from(BUCKET).list(projectId, { search: fileName, limit: 100 });
        if (listError || !files?.some((file) => file.name === fileName)) throw new ApiError("Загруженный файл не найден", 404);
        const { data: previous, error: previousError } = await admin.from("video_versions").select("version_number").eq("project_id", projectId).order("version_number", { ascending: false }).limit(1);
        if (previousError) throw new ApiError("Не удалось определить номер версии", 500);
        const duration = Number(body.duration_seconds);
        const { data, error } = await admin.from("video_versions").insert({
          project_id: projectId,
          storage_path: path,
          version_number: (previous?.[0]?.version_number ?? 0) + 1,
          duration_seconds: Number.isFinite(duration) && duration > 0 ? duration : null,
        }).select("id, version_number, duration_seconds, created_at").single();
        if (error || !data) throw new ApiError("Не удалось зарегистрировать версию", 500);
        await admin.from("projects").update({ status: "review" }).eq("id", projectId);
        return json({ version: data });
      }
    }

    const token = String(body.token ?? "");
    const link = await getActiveLink(admin, token);

    if (body.action === "get_review") {
      return json(await getReview(admin, link));
    }


    if (body.action === "create_comment_screenshot_url") {
      if (!link.can_comment) throw new ApiError("Для этой ссылки отправка комментариев отключена", 403);
      const sizeBytes = Number(body.size_bytes);
      if (!Number.isFinite(sizeBytes) || sizeBytes < 1 || sizeBytes > 3 * 1024 * 1024) throw new ApiError("Скриншот должен быть не более 3 МиБ");
      if (body.content_type !== "image/jpeg") throw new ApiError("Скриншот должен быть в формате JPEG");
      const path = `${link.project_id}/frame-${crypto.randomUUID()}.jpg`;
      const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error || !data) throw new ApiError("Не удалось подготовить загрузку скриншота", 500);
      return json({ path, upload_token: data.token });
    }

    if (body.action === "create_comment_audio_url") {
      if (!link.can_comment) throw new ApiError("Для этой ссылки запись комментариев отключена", 403);
      const sizeBytes = Number(body.size_bytes);
      const contentType = String(body.content_type ?? "");
      if (!Number.isFinite(sizeBytes) || sizeBytes < 1 || sizeBytes > 12 * 1024 * 1024) throw new ApiError("Голосовое сообщение должно быть не более 12 МиБ");
      if (!["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg"].includes(contentType)) throw new ApiError("Формат аудио не поддерживается");
      const extension = contentType === "audio/ogg" ? "ogg" : contentType === "audio/mp4" ? "m4a" : contentType === "audio/mpeg" ? "mp3" : "webm";
      const path = `${link.project_id}/voice-${crypto.randomUUID()}.${extension}`;
      const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error || !data) throw new ApiError("Не удалось подготовить загрузку аудио", 500);
      return json({ path, upload_token: data.token });
    }

    if (body.action === "add_comment") {
      if (!link.can_comment) throw new ApiError("Для этой ссылки комментарии отключены", 403);
      const text = typeof body.body === "string" ? body.body.trim() : "";
      const audioPath = typeof body.audio_path === "string" ? body.audio_path : null;
      const screenshotPath = typeof body.screenshot_path === "string" ? body.screenshot_path : null;
      const rawAnnotation = Array.isArray(body.annotation_data) ? body.annotation_data : [];
      if (rawAnnotation.length > 101) throw new ApiError("Слишком много элементов разметки");
      let totalPoints = 0;
      let frameItem: { type: string; data_url: string } | null = null;
      const annotationData = rawAnnotation.map((stroke: any) => {
        if (stroke?.type === "frame") {
          if (frameItem || typeof stroke.data_url !== "string" || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(stroke.data_url) || stroke.data_url.length > 180000) {
            throw new ApiError("Некорректный снимок кадра");
          }
          frameItem = { type: "frame", data_url: stroke.data_url };
          return frameItem;
        }
        if (!stroke || !Array.isArray(stroke.points)) throw new ApiError("Некорректная разметка кадра");
        totalPoints += stroke.points.length;
        if (!stroke.points.length || stroke.points.length > 2000 || totalPoints > 10000) throw new ApiError("Слишком много точек на рисунке");
        const color = typeof stroke.color === "string" && /^#[0-9a-f]{6}$/i.test(stroke.color) ? stroke.color : "#ff3b30";
        const points = stroke.points.map((point: any) => {
          const x = Number(point?.x), y = Number(point?.y);
          if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) throw new ApiError("Некорректные координаты рисунка");
          return { x, y };
        });
        return { color, points };
      });
      const seconds = Number(body.time_seconds);
      if ((!text && !audioPath && !annotationData.length) || text.length > 2000) throw new ApiError("Добавьте текст, голосовое сообщение или рисунок");
      if (annotationData.length > 100) throw new ApiError("Слишком много штрихов на рисунке");
      if (audioPath && !audioPath.startsWith(`${link.project_id}/voice-`)) throw new ApiError("Некорректный аудиофайл");
      if (!screenshotPath || !screenshotPath.startsWith(`${link.project_id}/frame-`) || !screenshotPath.endsWith(".jpg")) throw new ApiError("Для каждой правки требуется автоматический скриншот кадра видео");
      if (!Number.isFinite(seconds) || seconds < 0 || seconds > 10800) {
        throw new ApiError("Некорректный таймкод");
      }

      let versionId: string | null = null;
      if (body.video_version_id) {
        const { data: version } = await admin.from("video_versions")
          .select("id, duration_seconds")
          .eq("id", String(body.video_version_id))
          .eq("project_id", link.project_id)
          .maybeSingle();
        if (!version) throw new ApiError("Версия видео не найдена", 404);
        if (version.duration_seconds !== null && seconds > Number(version.duration_seconds)) {
          throw new ApiError("Таймкод выходит за длительность видео");
        }
        versionId = version.id;
      }

      const authorName = (typeof body.author_name === "string" ? body.author_name : link.label || (link.role === "client" ? "Заказчик" : "Исполнитель")).trim().slice(0, 80);
      const { data, error } = await admin.from("comments").insert({
        project_id: link.project_id,
        video_version_id: versionId,
        author_id: null,
        author_name: authorName || "Гость",
        time_seconds: seconds,
        body: text || (audioPath ? "Голосовой комментарий" : "Комментарий с рисунком"),
        audio_path: audioPath,
        screenshot_path: screenshotPath,
        annotation_data: annotationData,
        status: "open",
      }).select("id, video_version_id, time_seconds, body, author_name, status, audio_path, screenshot_path, annotation_data, created_at").single();
      if (error || !data) throw new ApiError("Не удалось сохранить комментарий", 500);
      await syncProjectFeedbackStatus(admin, link.project_id);
      return json({ comment: data });
    }

    if (body.action === "approve") {
      if (!link.can_approve) throw new ApiError("Для этой ссылки согласование отключено", 403);
      const { data, error } = await admin.from("projects")
        .update({ status: "approved" })
        .eq("id", link.project_id)
        .select("id, status")
        .single();
      if (error || !data) throw new ApiError("Не удалось согласовать версию", 500);
      return json({ project: data });
    }

    if (body.action === "create_upload_url") {
      if (!link.can_upload || link.role !== "contractor") {
        throw new ApiError("Для этой ссылки загрузка видео отключена", 403);
      }
      const fileName = typeof body.file_name === "string" ? body.file_name : "";
      const contentType = typeof body.content_type === "string" ? body.content_type : "";
      const sizeBytes = Number(body.size_bytes);
      if (!fileName || fileName.length > 180 || !Number.isFinite(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_FILE_SIZE) {
        throw new ApiError("Файл должен быть не более 50 МиБ");
      }
      if (!ALLOWED_TYPES.has(contentType)) throw new ApiError("Формат видео не поддерживается");

      const safeName = fileName.normalize("NFKC").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(-100);
      const path = `${link.project_id}/${crypto.randomUUID()}-${safeName}`;
      const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error || !data) throw new ApiError("Не удалось подготовить загрузку", 500);
      return json({ path, upload_token: data.token, signed_url: data.signedUrl });
    }

    if (body.action === "register_version") {
      if (!link.can_upload || link.role !== "contractor") {
        throw new ApiError("Для этой ссылки загрузка видео отключена", 403);
      }
      const path = String(body.path ?? "");
      if (!path.startsWith(`${link.project_id}/`) || path.length > 240) {
        throw new ApiError("Некорректный путь файла");
      }
      const fileName = path.split("/").at(-1) ?? "";
      const { data: files, error: listError } = await admin.storage.from(BUCKET)
        .list(link.project_id, { search: fileName, limit: 100 });
      if (listError || !files?.some((file) => file.name === fileName)) {
        throw new ApiError("Загруженный файл не найден", 404);
      }
      const { data: previous, error: previousError } = await admin.from("video_versions")
        .select("version_number")
        .eq("project_id", link.project_id)
        .order("version_number", { ascending: false })
        .limit(1);
      if (previousError) throw new ApiError("Не удалось определить номер версии", 500);
      const nextNumber = (previous?.[0]?.version_number ?? 0) + 1;
      const duration = Number(body.duration_seconds);
      const { data, error } = await admin.from("video_versions").insert({
        project_id: link.project_id,
        storage_path: path,
        version_number: nextNumber,
        duration_seconds: Number.isFinite(duration) && duration > 0 ? duration : null,
      }).select("id, version_number, duration_seconds, created_at").single();
      if (error || !data) throw new ApiError("Не удалось зарегистрировать версию", 500);
      return json({ version: data });
    }

    throw new ApiError("Неизвестное действие");
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    if (!(error instanceof ApiError)) console.error("reelreview-api error:", error);
    const message = error instanceof ApiError ? error.message : "Внутренняя ошибка сервера";
    return json({ error: message }, status);
  }
});

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.95.0';

const cfg = window.REELREVIEW_CONFIG;
if (!cfg?.supabaseUrl || !cfg?.supabasePublishableKey) throw new Error('Не настроен Supabase. Проверьте config.js.');
const db = createClient(cfg.supabaseUrl, cfg.supabasePublishableKey, {
  auth: {
    storage: window.localStorage,
    storageKey: 'timecodes-auth-v1',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'pkce'
  }
});
const $ = (s) => document.querySelector(s);
const views = ['#authView', '#dashboardView', '#guestView'];
const token = new URLSearchParams(location.search).get('share');
const ownerPreviewUrls = new Map();
const ownerPreviewTasks = new Map();
let authMode = 'login';
let review;
const show = (v) => views.forEach((s) => $(s).hidden = s !== v);
const msg = (s, t, err = false) => { const n = $(s); n.textContent = t || ''; n.classList.toggle('error', err); };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time = (v) => { v = Math.max(0, Number(v) || 0); return `${String(Math.floor(v/60)).padStart(2,'0')}:${String(Math.floor(v%60)).padStart(2,'0')}`; };

async function api(body) {
  const {data,error} = await db.functions.invoke('reelreview-api',{body});
  if (error) { let m=error.message; try { m=(await error.context?.json())?.error || m; } catch {} throw new Error(m); }
  if (data?.error) throw new Error(data.error);
  return data;
}

let ownerRealtimeChannel = null;
let ownerUnreadRefreshTimer = null;
let ownerUnreadRefreshRunning = false;
let ownerProjectRefreshTimer = null;
let ownerNoticeToastTimer = null;

function showOwnerNoticeToast(message) {
  let toast = document.querySelector('#ownerNoticeToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'ownerNoticeToast';
    toast.className = 'owner-notice-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.hidden = false;
  toast.classList.add('is-visible');
  clearTimeout(ownerNoticeToastTimer);
  ownerNoticeToastTimer = setTimeout(() => {
    toast.classList.remove('is-visible');
    setTimeout(() => { toast.hidden = true; }, 220);
  }, 4200);
}

async function refreshOwnerUnreadNotices(notifyProjectId = null) {
  if (ownerUnreadRefreshRunning) return;
  ownerUnreadRefreshRunning = true;
  try {
    const { data, error } = await db.rpc('get_owner_project_unread_counts');
    if (error) throw error;
    const counts = new Map((data || []).map(row => [row.project_id, Number(row.unread_count) || 0]));
    document.querySelectorAll('.project-card[data-project-id]').forEach(card => {
      const count = counts.get(card.dataset.projectId) || 0;
      const badge = card.querySelector('[data-unread-badge]');
      const label = card.querySelector('[data-read-label]');
      if (badge) {
        badge.textContent = count === 1 ? '1 новая правка' : count + ' новых правок';
        badge.hidden = count === 0;
        badge.setAttribute('aria-label', count ? count + ' непрочитанных правок' : 'Нет непрочитанных правок');
      }
      if (label) {
        label.textContent = count ? '' : 'Нет новых правок';
        label.hidden = count > 0;
      }
      card.classList.toggle('has-unread-feedback', count > 0);
    });
    if (notifyProjectId) {
      const card = document.querySelector('.project-card[data-project-id="' + CSS.escape(notifyProjectId) + '"]');
      if (card) {
        const title = card.querySelector('.project-card-heading h2')?.textContent?.trim() || 'Проект';
        showOwnerNoticeToast('Новая правка в проекте «' + title + '»');
      } else {
        showOwnerNoticeToast('Поступила новая правка от клиента');
      }
    }
  } catch (error) {
    console.warn('Не удалось обновить уведомления о правках:', error);
  } finally {
    ownerUnreadRefreshRunning = false;
  }
}

async function startOwnerNotifications() {
  if (ownerRealtimeChannel) {
    await db.removeChannel(ownerRealtimeChannel);
    ownerRealtimeChannel = null;
  }
  if (ownerUnreadRefreshTimer) {
    clearInterval(ownerUnreadRefreshTimer);
    ownerUnreadRefreshTimer = null;
  }
  const { data: { user } } = await db.auth.getUser();
  if (!user) return;
  ownerRealtimeChannel = db
    .channel('timecodes-owner-comments-' + user.id)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'comments'
    }, payload => {
      refreshOwnerUnreadNotices(payload.new?.project_id || null);
    })
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'projects',
      filter: 'owner_id=eq.' + user.id
    }, payload => {
      clearTimeout(ownerProjectRefreshTimer);
      ownerProjectRefreshTimer = setTimeout(() => {
        if (!document.body.classList.contains('client-review-mode') && !$('#dashboardView').hidden) {
          loadProjects().catch(error => console.warn('Timecodes: live project refresh failed:', error));
        }
      }, 180);
    })
    .subscribe((status, error) => {
      if (status === 'SUBSCRIBED') {
        console.info('Timecodes: live comment notifications connected');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn('Timecodes Realtime connection issue:', status, error || '');
      }
    });
  ownerUnreadRefreshTimer = setInterval(() => {
    if (document.visibilityState === 'visible') refreshOwnerUnreadNotices();
  }, 45000);
}

async function stopOwnerNotifications() {
  clearTimeout(ownerProjectRefreshTimer);
  ownerProjectRefreshTimer = null;
  if (ownerRealtimeChannel) {
    await db.removeChannel(ownerRealtimeChannel);
    ownerRealtimeChannel = null;
  }
  if (ownerUnreadRefreshTimer) {
    clearInterval(ownerUnreadRefreshTimer);
    ownerUnreadRefreshTimer = null;
  }
}

function authTab(mode) {
  authMode=mode;
  $('#loginTab').classList.toggle('active',mode==='login');
  $('#signupTab').classList.toggle('active',mode==='signup');
  $('#authSubmit').textContent=mode==='login'?'Войти':'Создать аккаунт';
  $('#authPassword').autocomplete=mode==='login'?'current-password':'new-password';
  $('#signupNameWrap').hidden=mode!=='signup';
  $('#signupName').required=mode==='signup';
  msg('#authMessage','');
}

async function authSubmit(e) {
  e.preventDefault();
  const email=$('#authEmail').value.trim(), password=$('#authPassword').value, displayName=$('#signupName').value.trim();
  $('#authSubmit').disabled=true; msg('#authMessage',authMode==='login'?'Выполняется вход…':'Создаём аккаунт…');
  try {
    if(authMode==='signup') {
      const {data,error}=await db.auth.signUp({email,password,options:{data:{full_name:displayName,display_name:displayName}}}); if(error) throw error;
      if(!data.session) { msg('#authMessage','Аккаунт создан. Подтвердите адрес по письму, затем войдите.'); return; }
    } else { const {error}=await db.auth.signInWithPassword({email,password}); if(error) throw error; }
    await dashboard();
  } catch(e) { msg('#authMessage',e.message||'Ошибка авторизации',true); }
  finally { $('#authSubmit').disabled=false; }
}


function accountDisplayName(user) {
  const metadata=user?.user_metadata||{};
  const full=(metadata.full_name||metadata.display_name||metadata.name||'').trim();
  if(full)return full;
  const email=(user?.email||'').split('@')[0];
  return email?email.replace(/[._-]+/g,' ').replace(/\b\p{L}/gu,ch=>ch.toUpperCase()):'пользователь';
}
function shortName(name) {
  const parts=String(name||'').trim().split(/\s+/).filter(Boolean);
  return parts.length>1?parts[0]+' '+parts[1][0]+'.':(parts[0]||'Аккаунт');
}
function applyAccountProfile(user) {
  const name=accountDisplayName(user), initial=(name.trim()[0]||'?').toLocaleUpperCase('ru-RU');
  const welcomeName=$('#welcomeName');
  if(welcomeName)welcomeName.textContent=name.split(/\s+/)[0];
  const sidebarName=$('#sidebarDisplayName');
  if(sidebarName)sidebarName.textContent=shortName(name);
  const profileAvatar=$('#profileAvatar');
  if(profileAvatar)profileAvatar.textContent=initial;
  const settingsAvatar=$('#settingsAvatar');
  if(settingsAvatar)settingsAvatar.textContent=initial;
  const displayNameInput=$('#settingsDisplayName');
  if(displayNameInput)displayNameInput.value=name;
  const emailInput=$('#settingsEmail');
  if(emailInput)emailInput.value=user?.email||'';
}
function showDashboardSection(section) {
  const projects=section!=='settings';
  ['.welcome-banner','.dashboard-heading','.project-toolbar','#projectMessage','#projectList','#dashboardFooter'].forEach(sel=>{
    const node=$(sel); if(node)node.hidden=!projects;
  });
  // The project creation modal is controlled only by its explicit New Project button.
  // Navigation must never change its visibility.
  const projectModal=$('#newProjectModal');
  if(projectModal && !document.body.classList.contains('modal-open')) projectModal.hidden=true;
  $('#settingsView').hidden=projects;
  $('#settingsView').style.display=projects?'none':'block';
  if(!projects) $('#settingsView').scrollIntoView({behavior:'smooth',block:'start'});
  document.querySelectorAll('[data-nav]').forEach(item=>item.classList.toggle('active',item.dataset.nav===section));
  $('#headerCaption').textContent=section==='settings'?'Настройки аккаунта':section==='archive'?'Архив проектов':section==='clients'?'Клиенты':'Мои проекты';
  if(section==='archive'||section==='projects') filterProjects();
}
async function openSettings() {
  const {data:{user},error}=await db.auth.getUser();
  if(error)throw error;
  if(!user)throw new Error('Сессия завершена. Войдите повторно.');
  applyAccountProfile(user);
  showDashboardSection('settings');
}
async function saveProfile(e) {
  e.preventDefault();
  const name=$('#settingsDisplayName').value.trim();
  if(!name){msg('#settingsMessage','Укажите имя.',true);return;}
  const button=$('#saveProfileBtn');button.disabled=true;button.textContent='Сохраняем…';
  try {
    const {data,error}=await db.auth.updateUser({data:{full_name:name,display_name:name}});
    if(error)throw error;
    applyAccountProfile(data.user);
    msg('#settingsMessage','Профиль обновлён.');
  } catch(error){msg('#settingsMessage',error.message||'Не удалось сохранить профиль.',true);}
  finally{button.disabled=false;button.textContent='Сохранить профиль';}
}
async function savePassword(e) {
  e.preventDefault();
  const password=$('#settingsPassword').value,confirm=$('#settingsPasswordConfirm').value;
  if(password.length<6){msg('#passwordMessage','Пароль должен содержать не менее 6 символов.',true);return;}
  if(password!==confirm){msg('#passwordMessage','Пароли не совпадают.',true);return;}
  const button=$('#savePasswordBtn');button.disabled=true;button.textContent='Обновляем…';
  try {
    const {error}=await db.auth.updateUser({password});
    if(error)throw error;
    $('#passwordSettingsForm').reset();msg('#passwordMessage','Пароль успешно обновлён.');
  } catch(error){msg('#passwordMessage',error.message||'Не удалось обновить пароль.',true);}
  finally{button.disabled=false;button.textContent='Обновить пароль';}
}

async function dashboard() {
  document.body.classList.remove('client-review-mode');
  const {data:{user},error}=await db.auth.getUser();
  if(error||!user) { show('#authView'); $('#signOutBtn').hidden=true; return; }
  applyAccountProfile(user);
  $('#signOutBtn').hidden=false; $('#headerCaption').textContent='Мои проекты'; show('#dashboardView'); showDashboardSection('projects'); await loadProjects(); await startOwnerNotifications();
}

async function loadProjects() {
  const box=$('#projectList'); if(!box || !document.contains(box)) return;
  box.innerHTML='<p class="muted-copy">Загружаем проекты…</p>';
  const {data:projects,error}=await db.from('projects').select('id,name,client_name,status,created_at,archived_at,owner_last_viewed_at').order('created_at',{ascending:false});
  if(error) { box.textContent=error.message; return; }
  if(!projects?.length) { box.innerHTML='<div class="empty-state"><h2>Пока нет проектов</h2><p>Создайте первый проект, чтобы отправить ссылку на согласование.</p></div>'; return; }
  const projectIds=projects.map(p=>p.id);
  const {data:links,error:linkError}=await db.from('share_links').select('id,project_id,role,label,expires_at,revoked_at,created_at').in('project_id',projectIds).order('created_at',{ascending:false});
  if(linkError) { box.textContent=linkError.message; return; }
  const byProject=new Map(); for(const l of links||[]) byProject.set(l.project_id,[...(byProject.get(l.project_id)||[]),l]);
  const {data:versionRows,error:versionError}=await db.from('video_versions').select('project_id,version_number,created_at,storage_path').in('project_id',projectIds).order('version_number',{ascending:false});
  if(versionError){box.textContent=versionError.message;return;}
  const latestVersionByProject=new Map();
  for(const version of versionRows||[])if(!latestVersionByProject.has(version.project_id))latestVersionByProject.set(version.project_id,version);
  const {data:unreadRows,error:unreadError}=await db.rpc('get_owner_project_unread_counts');
  if(unreadError){box.textContent=unreadError.message;return;}
  const unreadByProject=new Map((unreadRows||[]).map(row=>[row.project_id,Number(row.unread_count)||0]));
  const {data:feedbackRows,error:feedbackError}=await db.from('comments').select('project_id,status').in('project_id',projects.map(p=>p.id));
  if(feedbackError){box.textContent=feedbackError.message;return;}
  const archivedProjectIds=new Set(projects.filter(p=>!!p.archived_at).map(p=>p.id));
  const activeByProject=new Map();
  const commentsByProject=new Map();
  for(const row of feedbackRows||[]){
    commentsByProject.set(row.project_id,(commentsByProject.get(row.project_id)||0)+1);
    if(row.status!=='done'&&!archivedProjectIds.has(row.project_id)) activeByProject.set(row.project_id,(activeByProject.get(row.project_id)||0)+1);
  }
  const activeFeedbackTotal=[...activeByProject.values()].reduce((sum,count)=>sum+count,0);
  const archivedProjectTotal=archivedProjectIds.size;
  const archiveNav=document.querySelector('[data-nav="archive"]');
  if(archiveNav) archiveNav.innerHTML='<span class="nav-icon">◷</span>Архив <span class="nav-count">'+archivedProjectTotal+'</span>';
  const changesFilter=document.querySelector('[data-filter="changes"]');
  if(changesFilter) changesFilter.innerHTML='<span class="filter-dot orange"></span>Активные правки <span class="filter-count">'+activeFeedbackTotal+'</span>';
  box.innerHTML=projects.map(p=>{
    const linksFor=byProject.get(p.id)||[];
    const rows=linksFor.map(l=>{const expired=l.expires_at&&Date.parse(l.expires_at)<=Date.now(), disabled=!!l.revoked_at||!!expired, status=l.revoked_at?'Отозвана':expired?'Истекла':'Активна'; return `<div class="managed-link"><span>${l.role==='contractor'?'Исполнитель':'Заказчик'} · ${status}<small>До ${new Date(l.expires_at).toLocaleString('ru-RU')}</small></span>${disabled?'':`<button class="tiny" data-revoke-link="${esc(l.id)}" type="button">Отозвать</button>`}</div>`;}).join('');
    const activeFeedbackCount=activeByProject.get(p.id)||0;
    const state=p.archived_at?'archived':activeFeedbackCount>0?'changes':p.status==='approved'?'approved':p.status==='draft'?'draft':'review';
    const stateLabel=state==='archived'?'В архиве':state==='approved'?'Согласовано':state==='draft'?'Черновик':state==='changes'?'Нужны правки':'На проверке';
    const stateClass=state==='archived'?'status-archived':state==='approved'?'status-approved':state==='draft'?'status-draft':state==='changes'?'status-changes':'status-review';
    const tone=(projects.indexOf(p)%4)+1;
    const commentCount=commentsByProject.get(p.id)||0;
    const hasActiveLink=linksFor.some(link=>!link.revoked_at&&(!link.expires_at||Date.parse(link.expires_at)>Date.now()));
    const latestVersion=latestVersionByProject.get(p.id)||null;
    const cachedPreview=ownerPreviewUrls.get(p.id)||null;
    const previewUrl=cachedPreview?.src||'';
    const unreadCount=unreadByProject.get(p.id)||0;
    return `<article class="project-card" data-project-id="${esc(p.id)}" data-status="${state}" data-search="${esc((p.name+' '+(p.client_name||'')).toLowerCase())}">
      <div class="project-thumb ${latestVersion?'has-video':'no-video'}" data-project-preview="${esc(p.id)}" data-video-path="${latestVersion?esc(latestVersion.storage_path):''}" data-version="${latestVersion?latestVersion.version_number:''}" aria-label="${latestVersion?'Кадр из загруженного видео':'Видео ещё не загружено'}">
        ${previewUrl?`<img class="project-thumb-image" src="${esc(previewUrl)}" alt="Кадр из видео ${esc(p.name)}" loading="lazy">`:''}
      </div>
      <div class="project-card-content">
        <div class="project-card-heading">
          <div class="project-title-line">
            <h2>${esc(p.name)}</h2>
            <span class="status-pill ${stateClass}">${stateLabel}</span>
          </div>
          <p>${esc(p.client_name||'Клиент не указан')}</p>
        </div>
        <div class="project-card-meta">
          <span class="project-comment-count"><i class="meta-dot"></i>${commentCount} ${commentCount===1?'комментарий':commentCount>=2&&commentCount<=4?'комментария':'комментариев'}</span>
          <span class="project-link-state ${hasActiveLink?'is-active':''}">${hasActiveLink?'Ссылка активна':'Ссылки нет'}</span>
          ${state!=='archived'?'<button type="button" class="project-feedback-trigger" data-owner-feedback-toggle>Правки <span class="active-feedback-count" '+(activeByProject.get(p.id)?'':'hidden')+'>'+(activeByProject.get(p.id)||0)+'</span><span class="feedback-unread-badge" data-unread-badge '+(unreadCount?'':'hidden')+'>'+(unreadCount?'Новые: '+unreadCount:'')+'</span></button>':''}
        </div>
        <div class="project-actions">
          ${state==='archived'
            ?'<button class="secondary" data-restore-project type="button">Восстановить</button>'
            :'<button class="primary project-share-action" data-create-link="client" type="button"><span class="action-icon">↗</span><span>Ссылка клиенту</span></button><button class="secondary project-upload-toggle" data-owner-toggle type="button"><span class="action-icon">＋</span><span>Новая версия</span></button>'}
        </div>
        ${state==='archived'?'':'<button class="archive-action" data-archive-project type="button">Переместить в архив</button>'}
      </div>
      <div class="owner-review" hidden><h3>Правки клиента</h3><div class="owner-review-content"><p class="muted-copy">Нажмите «Правки», чтобы загрузить комментарии.</p></div></div>
      <div class="link-result" aria-live="polite"></div>
      <div class="owner-upload" hidden>
        <div class="upload-panel-heading"><div><span class="eyebrow">НОВЫЙ МОНТАЖ</span><h3>Новая версия видео</h3></div><span class="upload-limit-badge">до 50 МиБ</span></div>
        <label class="upload-dropzone" for="owner-file-${esc(p.id)}">
          <input id="owner-file-${esc(p.id)}" type="file" accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv" data-owner-file>
          <span class="upload-dropzone-icon" aria-hidden="true">↑</span>
          <span class="upload-dropzone-copy"><strong>Перетащите видео сюда</strong><small>или нажмите, чтобы выбрать файл</small></span>
          <span class="upload-file-name" data-upload-file-name>Файл не выбран</span>
        </label>
        <p class="upload-feedback" data-upload-feedback aria-live="polite" hidden></p>
        <div class="upload-footer"><button class="secondary upload-submit" data-owner-upload type="button" disabled>Загрузить видео</button><span class="upload-format-note">MP4 · MOV · WebM · MKV</span></div>
        <div class="upload-progress" data-upload-progress hidden><span></span></div>
      </div>
      ${rows?`<details class="link-manager"><summary>Созданные ссылки <span class="link-manager-count">${linksFor.length}</span></summary><div class="link-manager-list">${rows}</div></details>`:''}
    </article>`;
  }).join('');
  if(!document.contains(box)) return;
  box.querySelectorAll('.project-card').forEach(restoreSavedClientLink);
  hydrateOwnerVideoPreviews(box);
  filterProjects();
}


async function hydrateOwnerVideoPreviews(root=document){
  const cards=[...(root.matches?.('.project-card')?[root]:[]),...root.querySelectorAll('.project-card')];
  const jobs=cards.map(async card=>{
    const preview=card.querySelector('[data-project-preview][data-video-path]');
    const path=preview?.dataset.videoPath;
    if(!preview||!path||preview.dataset.previewReady==='true')return;
    const projectId=card.dataset.projectId;
    if(ownerPreviewUrls.has(projectId)){
      setOwnerPreview(preview,ownerPreviewUrls.get(projectId),preview.dataset.version);
      return;
    }
    if(!ownerPreviewTasks.has(projectId)){
      ownerPreviewTasks.set(projectId,(async()=>{
        const {data,error}=await db.storage.from('reelreview-videos').createSignedUrl(path,600);
        if(error)throw error;
        const url=data?.signedUrl;
        if(!url)throw new Error('Не удалось создать ссылку на видео');
        let frame;
        try{
          frame=await extractVideoPreview(url);
        }catch(previewError){
          console.warn('Не удалось извлечь кадр через canvas, используем видеопревью:',previewError);
          frame={fallbackUrl:url};
        }
        ownerPreviewUrls.set(projectId,frame);
        return frame;
      })().finally(()=>ownerPreviewTasks.delete(projectId)));
    }
    try{
      const frame=await ownerPreviewTasks.get(projectId);
      if(preview.isConnected)setOwnerPreview(preview,frame,preview.dataset.version);
    }catch(error){
      console.warn('Не удалось создать превью проекта:',projectId,error);
      preview.classList.add('preview-error');
    }
  });
  await Promise.allSettled(jobs);
}
function extractVideoPreview(url){
  return new Promise((resolve,reject)=>{
    const video=document.createElement('video');
    video.preload='metadata';
    video.muted=true;
    video.playsInline=true;
    video.crossOrigin='anonymous';
    video.onloadedmetadata=()=>{
      const target=Math.min(1.5,Math.max(0,(video.duration||0)*0.08));
      try{video.currentTime=target;}catch(error){reject(error);}
    };
    video.onseeked=()=>{
      try{
        const width=video.videoWidth,height=video.videoHeight;
        if(!width||!height)throw new Error('Видео не содержит доступного кадра');
        const max=960,scale=Math.min(1,max/Math.max(width,height));
        const canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.round(width*scale));
        canvas.height=Math.max(1,Math.round(height*scale));
        const context=canvas.getContext('2d',{alpha:false});
        if(!context)throw new Error('Canvas недоступен');
        context.drawImage(video,0,0,canvas.width,canvas.height);
        resolve({src:canvas.toDataURL('image/jpeg',0.78),width,height});
      }catch(error){reject(error);}
      finally{video.removeAttribute('src');video.load();}
    };
    video.onerror=()=>reject(new Error('Браузер не смог прочитать кадр видео'));
    video.src=url;
  });
}
function setOwnerPreview(preview,frame){
  preview.querySelectorAll('.project-thumb-image,.project-thumb-video').forEach(node=>node.remove());
  if(frame?.fallbackUrl){
    const video=document.createElement('video');
    video.className='project-thumb-video';
    video.muted=true;
    video.playsInline=true;
    video.preload='metadata';
    video.disablePictureInPicture=true;
    video.setAttribute('aria-label','Кадр из загруженного видео');
    video.addEventListener('loadedmetadata',()=>{
      try{video.currentTime=Math.min(1.5,Math.max(0,(video.duration||0)*0.08));}
      catch{video.pause();}
    },{once:true});
    video.addEventListener('seeked',()=>video.pause(),{once:true});
    video.addEventListener('error',()=>preview.classList.add('preview-error'),{once:true});
    video.src=frame.fallbackUrl;
    preview.prepend(video);
  }else if(frame?.src){
    const img=document.createElement('img');
    img.className='project-thumb-image';
    img.alt='Кадр из загруженного видео';
    img.loading='lazy';
    img.src=frame.src;
    preview.prepend(img);
  }else{
    preview.classList.add('preview-error');
  }
  preview.dataset.previewReady='true';
  preview.classList.add('has-video');
  preview.classList.remove('no-video');
}

async function createProject(e) {
  e.preventDefault(); const {data:{user},error:userError}=await db.auth.getUser(); if(userError||!user) throw new Error('Войдите в аккаунт повторно.');
  const name=$('#projectName').value.trim(), client=$('#clientName').value.trim(); if(!name) return;
  const {error}=await db.from('projects').insert({owner_id:user.id,name,client_name:client||null,status:'review'}); if(error) throw error;
  $('#createProjectForm').reset(); closeProjectModal(); msg('#projectMessage','Проект создан.'); await loadProjects();
}



let activeOwnerFeedbackCard=null;
function openOwnerFeedbackModal(card,panel){
  closeOwnerFeedbackModal(false);
  const modal=document.createElement('div');
  modal.className='owner-feedback-backdrop';
  modal.id='ownerFeedbackModal';
  modal.innerHTML='<section class="owner-feedback-dialog" role="dialog" aria-modal="true" aria-labelledby="ownerFeedbackTitle"><header class="owner-feedback-header"><div><h2 id="ownerFeedbackTitle">Правки клиента</h2><p class="owner-feedback-project"></p></div><button type="button" class="owner-feedback-close" aria-label="Закрыть окно">×</button></header><div class="owner-feedback-scroll"></div></section>';
  modal.querySelector('.owner-feedback-project').textContent=card.querySelector('.project-card-heading h2')?.textContent?.trim()||'Проект';
  modal.querySelector('.owner-feedback-scroll').appendChild(panel);
  panel.hidden=false;
  document.body.appendChild(modal);
  document.body.classList.add('owner-feedback-open');
  activeOwnerFeedbackCard=card;
  modal.querySelector('.owner-feedback-close').addEventListener('click',()=>closeOwnerFeedbackModal());
  modal.addEventListener('click',event=>{if(event.target===modal)closeOwnerFeedbackModal();});
  document.addEventListener('keydown',ownerFeedbackEscape);
  modal.querySelector('.owner-feedback-close').focus();
  return true;
}
function ownerFeedbackEscape(event){if(event.key==='Escape')closeOwnerFeedbackModal();}
function closeOwnerFeedbackModal(restore=true){
  const modal=document.querySelector('#ownerFeedbackModal');
  if(!modal)return;
  const panel=modal.querySelector('.owner-review');
  if(restore&&activeOwnerFeedbackCard?.isConnected&&panel){
    activeOwnerFeedbackCard.appendChild(panel);
    panel.hidden=true;
  }
  modal.remove();
  document.body.classList.remove('owner-feedback-open');
  document.removeEventListener('keydown',ownerFeedbackEscape);
  activeOwnerFeedbackCard=null;
}
function findOwnerFeedbackCard(element){
  return element.closest('.project-card')||document.querySelector('.project-card[data-project-id="'+CSS.escape(document.querySelector('#ownerFeedbackModal .owner-review')?.closest('.project-card')?.dataset.projectId||'')+'"]')||activeOwnerFeedbackCard;
}

async function refreshOwnerCardPreview(card){
  const projectId=card?.dataset?.projectId;
  const preview=card?.querySelector('[data-project-preview]');
  if(!projectId||!preview)return;
  const {data:latest,error}=await db.from('video_versions')
    .select('version_number,storage_path')
    .eq('project_id',projectId)
    .order('version_number',{ascending:false})
    .limit(1)
    .maybeSingle();
  if(error)throw error;
  ownerPreviewUrls.delete(projectId);
  preview.dataset.videoPath=latest?.storage_path||'';
  preview.dataset.version=latest?.version_number||'';
  preview.dataset.previewReady='false';
  preview.classList.toggle('no-video',!latest);
  preview.classList.toggle('has-video',!!latest);
  preview.classList.remove('preview-error');
  preview.querySelectorAll('.project-thumb-image,.project-thumb-video').forEach(node=>node.remove());
  await hydrateOwnerVideoPreviews(card);
}

async function refreshOwnerCard(card, offset=0, append=false) {
  const projectId=card?.dataset?.projectId||activeOwnerFeedbackCard?.dataset?.projectId;
  if(!projectId) throw new Error('Не удалось определить проект для загрузки правок. Закройте окно и откройте правки снова.');
  const data=await api({action:'owner_review',project_id:projectId,offset});
  const box=card?.querySelector('.owner-review-content')
    || document.querySelector('#ownerFeedbackModal .owner-review-content')
    || document.querySelector('.owner-review-content');
  if(!box || !document.contains(box)) throw new Error('Окно правок больше недоступно. Закройте его и откройте заново.');
  const versions=data.versions||[], comments=data.comments||[];
  const latest=versions[0];
  const versionHtml=latest? `<p class="owner-current-version">Текущая версия: <strong>v${latest.version_number}</strong> · ${new Date(latest.created_at).toLocaleString('ru-RU')}</p>`:'<p class="muted-copy">Видео ещё не загружено.</p>';
  const commentsHtml=comments.map(c=>`<div class="owner-comment"><span class="owner-comment-time">${time(c.time_seconds)}</span><div><strong>${esc(c.author_name||'Клиент')}</strong><p>${esc(c.body)}</p>${c.screenshot_url?`<a class="owner-comment-screenshot" href="${esc(c.screenshot_url)}" target="_blank" rel="noopener"><img src="${esc(c.screenshot_url)}" alt="Кадр видео в момент правки" loading="lazy"></a>`:''}${c.audio_url?`<audio controls preload="none" src="${esc(c.audio_url)}"></audio>`:''}${Array.isArray(c.annotation_data)&&c.annotation_data.length?`<div class="owner-annotation">${annotationSvg(c.annotation_data)}</div>`:''}<small>${new Date(c.created_at).toLocaleString('ru-RU')}</small><label class="owner-done-toggle ${c.status==='done'?'is-done':''}"><input type="checkbox" data-comment-done="${c.id}" ${c.status==='done'?'checked':''}><span class="owner-done-check" aria-hidden="true"></span><span class="owner-done-label">${c.status==='done'?'Выполнено':'Отметить выполненным'}</span></label></div></div>`).join('');
  const oldList=box.querySelector('.owner-comments-list');
  const listHtml=append&&oldList?oldList.innerHTML+commentsHtml:commentsHtml;
  const total=Number(data.comments_count)||0, loaded=Math.min(offset+comments.length,total);
  box.innerHTML=versionHtml+`<div class="owner-comments-summary">Показано ${loaded} из ${total} правок</div><div class="owner-comments-list">${listHtml||'<p class="muted-copy">Пока нет правок от клиента.</p>'}</div>${loaded<total?`<button type="button" class="secondary owner-load-more" data-owner-load-more data-offset="${loaded}">Показать ещё 10 правок</button>`:''}`;
}
function getSupportedVideoMime(file){
  const extension=(file.name.split('.').pop()||'').toLowerCase();
  const known={
    mp4:'video/mp4',
    mov:'video/quicktime',
    webm:'video/webm',
    mkv:'video/x-matroska'
  };
  const mime=known[extension]||file.type;
  return ['video/mp4','video/quicktime','video/webm','video/x-matroska'].includes(mime)?mime:null;
}
function syncUploadFileUI(input){
  const panel=input.closest('.owner-upload');
  if(!panel)return;
  const file=input.files?.[0]||null;
  const name=panel.querySelector('[data-upload-file-name]');
  const button=panel.querySelector('[data-owner-upload]');
  const feedback=panel.querySelector('[data-upload-feedback]');
  let issue='';
  if(file&&file.size>50*1024*1024)issue='Файл больше лимита 50 МиБ.';
  else if(file&&!getSupportedVideoMime(file))issue='Формат не поддерживается. Выберите MP4, MOV, WebM или MKV.';
  if(name){
    name.textContent=file?file.name:'Файл не выбран';
    name.classList.toggle('has-file',!!file&&!issue);
    name.classList.toggle('has-error',!!issue);
    name.title=file?.name||'';
  }
  if(feedback){
    feedback.textContent=issue||(file?'Файл готов к загрузке. '+(file.size/1024/1024).toFixed(1)+' МиБ':'');
    feedback.hidden=!file;
    feedback.classList.toggle('is-error',!!issue);
  }
  if(button&&!panel.classList.contains('is-uploading'))button.disabled=!file||!!issue;
}
async function uploadOwnerVersion(button) {
  const card=button.closest('.project-card'),input=card?.querySelector('[data-owner-file]'),file=input?.files?.[0];
  if(!file)throw new Error('Сначала выберите видеофайл.');
  const contentType=getSupportedVideoMime(file);
  if(file.size>50*1024*1024)throw new Error('Файл превышает лимит 50 МиБ.');
  if(!contentType)throw new Error('Поддерживаются только MP4, MOV, WebM и MKV.');
  const panel=button.closest('.owner-upload');
  const progress=panel?.querySelector('[data-upload-progress]');
  button.disabled=true;
  panel?.classList.add('is-uploading');
  if(progress)progress.hidden=false;
  const originalLabel=button.textContent;
  try{
    button.textContent='Подготавливаем загрузку…';
    const signed=await api({action:'create_owner_upload_url',project_id:card.dataset.projectId,file_name:file.name,content_type:contentType,size_bytes:file.size});
    button.textContent='Загружаем видео…';
    const {error}=await db.storage.from('reelreview-videos').uploadToSignedUrl(signed.path,signed.upload_token,file,{contentType,upsert:false});
    if(error)throw error;
    let seconds=null;
    try{seconds=await duration(file);}catch{}
    await api({action:'register_owner_version',project_id:card.dataset.projectId,path:signed.path,duration_seconds:seconds});
    input.value='';
    syncUploadFileUI(input);
    msg('#projectMessage','Новая версия загружена. Клиент увидит её по прежней ссылке.');
    await refreshOwnerCardPreview(card);
    await refreshOwnerCard(card);
    const status=card.querySelector('.status-pill');
    if(status){status.textContent='На согласовании';status.className='status-pill status-review';}
  }finally{
    panel?.classList.remove('is-uploading');
    if(progress)progress.hidden=true;
    button.textContent=originalLabel;
    button.disabled=!input?.files?.length;
  }
}
const clientLinkStorageKey = projectId => 'timecodes-client-link-v1:' + projectId;
function displayCreatedLink(card, d) {
  const url=d.share_url||`${location.origin}/?share=${encodeURIComponent(d.token)}`;
  try{localStorage.setItem(clientLinkStorageKey(card.dataset.projectId),JSON.stringify({url,expires_at:d.expires_at}));}catch{}
  const box=card?.querySelector('.link-result');
  if(!box) return;
  const expiresLabel=new Date(d.expires_at).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  box.innerHTML=`<details class="created-link-details"><summary><span class="created-link-label">Ссылка готова</span><span class="created-link-expiry">Действует до ${expiresLabel}</span></summary><div class="created-link-actions"><a href="${esc(url)}" target="_blank" rel="noopener">Открыть ссылку ↗</a><button class="tiny" data-copy-link type="button">Копировать</button></div></details>`;
  box.querySelector('[data-copy-link]').addEventListener('click',async()=>{await navigator.clipboard.writeText(url);box.querySelector('[data-copy-link]').textContent='Скопировано';});
}
function restoreSavedClientLink(card){
  let saved;try{saved=JSON.parse(localStorage.getItem(clientLinkStorageKey(card.dataset.projectId))||'null');}catch{}
  if(!saved?.url||!saved.expires_at||Date.parse(saved.expires_at)<=Date.now()){try{localStorage.removeItem(clientLinkStorageKey(card.dataset.projectId));}catch{}return;}
  displayCreatedLink(card,{share_url:saved.url,expires_at:saved.expires_at});
  const button=card.querySelector('[data-create-link]');if(button)button.textContent='↗ Открыть ссылку';
}
async function createLink(button) {
  const card=button.closest('.project-card');
  let saved;try{saved=JSON.parse(localStorage.getItem(clientLinkStorageKey(card.dataset.projectId))||'null');}catch{}
  if(saved?.url&&saved.expires_at&&Date.parse(saved.expires_at)>Date.now())return {projectId:card.dataset.projectId,data:{share_url:saved.url,expires_at:saved.expires_at}};
  try{localStorage.removeItem(clientLinkStorageKey(card.dataset.projectId));}catch{}
  const data=await api({action:'create_link',project_id:card.dataset.projectId,role:'client',label:'Клиент',can_comment:true,can_upload:false,can_approve:true,expires_in_hours:168});
  return {projectId:card.dataset.projectId,data};
}


function annotationSvg(annotation) {
  const items=Array.isArray(annotation)?annotation:[];
  const frame=items.find(item=>item?.type==='frame'&&typeof item.data_url==='string'&&item.data_url.startsWith('data:image/jpeg;base64,'));
  const strokes=items.filter(item=>Array.isArray(item?.points));
  const paths=strokes.slice(0,100).map(stroke=>{
    const points=Array.isArray(stroke.points)?stroke.points.filter(p=>Number.isFinite(Number(p?.x))&&Number.isFinite(Number(p?.y))).slice(0,2000):[];
    if(!points.length)return '';
    const coords=points.map(p=>[Math.max(0,Math.min(1,Number(p.x)))*1000,Math.max(0,Math.min(1,Number(p.y)))*563]);
    const d=coords.map((p,i)=>(i?'L':'M')+p[0].toFixed(1)+' '+p[1].toFixed(1)).join(' ');
    const color=/^#[0-9a-f]{6}$/i.test(stroke.color||'')?stroke.color:'#ff3b30';
    return points.length===1?'<circle cx="'+coords[0][0]+'" cy="'+coords[0][1]+'" r="7" fill="'+color+'"/>':'<path d="'+d+'" fill="none" stroke="'+color+'" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>';
  }).join('');
  if(!frame&&!paths)return '';
  return '<svg class="annotation-svg" viewBox="0 0 1000 563" role="img" aria-label="Кадр видео с разметкой">'+(frame?'<image href="'+frame.data_url+'" x="0" y="0" width="1000" height="563" preserveAspectRatio="xMidYMid meet"/>':'<rect width="1000" height="563" fill="#253746"/>')+paths+'</svg>';
}
function renderComments(rows) {
  const box=$('#guestComments');
  const count=$('#noteCount'); if(count)count.textContent=(rows?.length||0)+' '+((rows?.length||0)===1?'комментарий':'комментариев');
  const video=$('#guestVideoStage video');
  const duration=video?.duration||review?.versions?.[0]?.duration_seconds||0;
  const markers=(rows||[]).filter(c=>Number.isFinite(Number(c.time_seconds))&&Number(c.time_seconds)>=0).map(c=>{
    const pct=duration>0?Math.min(100,Math.max(0,Number(c.time_seconds)/duration*100)):0;
    return '<button class="timeline-marker" type="button" style="left:'+pct+'%" data-seek="'+Number(c.time_seconds)+'" aria-label="Комментарий '+time(c.time_seconds)+'" title="'+time(c.time_seconds)+'"></button>';
  }).join('');
  const track=$('#videoTimeline');
  if(track){
    track.querySelectorAll('.timeline-marker').forEach(marker=>marker.remove());
    if(markers)track.insertAdjacentHTML('beforeend',markers);
  }
  box.innerHTML=rows?.length?rows.map(c=>'<article class="note note-client"><div class="note-client-heading"><button class="note-time note-jump" type="button" data-seek="'+(Number(c.time_seconds)||0)+'">'+time(c.time_seconds)+'</button><span class="comment-status">'+(c.status==='done'?'Готово':c.status==='in_progress'?'В работе':'Открыто')+'</span></div><p class="note-text">'+esc(c.body||'Без текстового описания')+'</p>'+(c.screenshot_url?'<a class="comment-screenshot" href="'+esc(c.screenshot_url)+'" target="_blank" rel="noopener"><img src="'+esc(c.screenshot_url)+'" alt="Кадр видео в момент правки" loading="lazy"></a>':'')+(Array.isArray(c.annotation_data)&&c.annotation_data.length?'<div class="annotation-preview">'+annotationSvg(c.annotation_data)+'</div>':'')+(c.audio_url?'<audio class="comment-audio" controls preload="none" src="'+esc(c.audio_url)+'"></audio>':'')+'<span class="note-author">'+esc(c.author_name||'Участник')+' · '+new Date(c.created_at).toLocaleString('ru-RU')+'</span></article>').join(''):'<p class="empty-note">Пока нет комментариев.</p>';
}
function formatClock(value) {
  const n=Math.max(0,Number(value)||0),h=Math.floor(n/3600),m=Math.floor(n%3600/60),s=Math.floor(n%60);
  return h?h+':'+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0'):m+':'+String(s).padStart(2,'0');
}
function updatePlayerUI(video) {
  if(!video)return;
  const duration=Number.isFinite(video.duration)?video.duration:0;
  const current=Number.isFinite(video.currentTime)?video.currentTime:0;
  const fill=$('#timelineProgress'),elapsed=$('#playerElapsed'),total=$('#playerDuration');
  const play=$('#playerPlay'),volume=$('#playerVolume'),mute=$('#playerMute');
  const track=$('#videoTimeline'),speed=$('#playerSpeed');
  if(fill)fill.style.width=(duration?Math.min(100,current/duration*100):0)+'%';
  if(elapsed)elapsed.textContent=formatClock(current);
  if(total)total.textContent=formatClock(duration);
  if(play){play.textContent=video.paused?'▶':'Ⅱ';play.setAttribute('aria-label',video.paused?'Воспроизвести':'Пауза');play.classList.toggle('is-playing',!video.paused);}
  if(volume&&document.activeElement!==volume)volume.value=String(video.volume);
  if(mute){mute.textContent=video.muted||video.volume===0?'◖×':'◖))';mute.setAttribute('aria-label',video.muted?'Включить звук':'Выключить звук');mute.classList.toggle('is-muted',video.muted||video.volume===0);}
  if(speed)speed.textContent=(video.playbackRate||1).toFixed(video.playbackRate===1?0:2).replace(/0+$/,'').replace(/\.$/,'')+'×';
  if(track){track.setAttribute('aria-valuemax',String(Math.round(duration)));track.setAttribute('aria-valuenow',String(Math.round(current)));}
  const frame=$('#guestVideoStage .player-frame');if(frame)frame.classList.toggle('is-playing',!video.paused);
  document.querySelectorAll('.timeline-marker,.note-jump').forEach(item=>item.classList.toggle('is-active',Math.abs(Number(item.dataset.seek)-current)<0.75));
}
function seekVideo(seconds) {
  const video=$('#guestVideoStage video');
  if(!video)return;
  video.currentTime=Math.max(0,Math.min(Number(seconds)||0,Number.isFinite(video.duration)?video.duration:Number(seconds)||0));
  updatePlayerUI(video);
}
function setupPlayer(src, projectName='Видео', versionNumber=null) {
  const stage=$('#guestVideoStage');
  if(stage._playerResizeObserver){stage._playerResizeObserver.disconnect();stage._playerResizeObserver=null;}
  const safeTitle=esc(projectName||'Видео');
  const versionLabel=versionNumber?'v'+esc(versionNumber):'ПРЕДПРОСМОТР';
  stage.innerHTML='<div class="player-frame player-window is-loading">'+
    '<div class="player-window-bar"><div class="player-window-dots" aria-hidden="true"><i></i><i></i><i></i></div><div class="player-window-title"><span class="player-file-icon" aria-hidden="true">▶</span><span id="playerFileName">'+safeTitle+'</span></div><span class="player-window-version">'+versionLabel+'</span></div>'+
    '<div class="player-stage"><div class="player-media-wrap"><video class="real-video" playsinline preload="metadata" crossorigin="anonymous"></video>'+
      '<button class="player-center-play" id="playerCenterPlay" type="button" aria-label="Воспроизвести видео">▶</button>'+
      '<div class="player-loading" id="playerLoading"><span class="player-loading-spinner"></span><span>Загружаем видео</span></div>'+
      '<div class="player-controlbar" aria-label="Управление видео">'+
        '<div class="player-controlbar-main">'+
          '<div class="player-volume-group"><button id="playerMute" class="player-control-btn player-mute" type="button" aria-label="Выключить звук">◖))</button><input id="playerVolume" class="player-volume" type="range" min="0" max="1" step="0.05" value="1" aria-label="Громкость"></div>'+
          '<div class="player-transport-group"><button id="playerBack" class="player-control-btn player-skip" type="button" aria-label="Назад на 5 секунд">↶<small>5</small></button><button id="playerPlay" class="player-control-btn player-play" type="button" aria-label="Воспроизвести">▶</button><button id="playerForward" class="player-control-btn player-skip" type="button" aria-label="Вперёд на 5 секунд">↷<small>5</small></button></div>'+
          '<div class="player-tools-group"><button id="playerSpeed" class="player-control-btn player-speed" type="button" aria-label="Скорость воспроизведения">1×</button><button id="playerFullscreen" class="player-control-btn player-fullscreen" type="button" aria-label="На весь экран">⛶</button></div>'+
        '</div>'+
        '<div class="player-controlbar-timeline"><span id="playerElapsed">0:00</span><div class="player-track" id="videoTimeline" role="slider" tabindex="0" aria-label="Таймлайн видео и правок" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><span class="player-track-bg"></span><span class="timeline-progress" id="timelineProgress"></span></div><span id="playerDuration">0:00</span></div>'+
      '</div></div></div></div>';
  const frame=stage.querySelector('.player-frame');
  const surface=stage.querySelector('.player-stage');
  const mediaWrap=stage.querySelector('.player-media-wrap');
  const video=stage.querySelector('video');
  const fitVideoToStage=()=>{
    if(!video.videoWidth||!video.videoHeight)return;
    const ratio=video.videoWidth/video.videoHeight;
    const mobile=window.matchMedia('(max-width:700px)').matches;
    const maxHeight=Math.min(window.innerHeight*(mobile?.57:.72),mobile?600:800);
    const maxWidth=Math.max(190,surface.clientWidth-(mobile?16:48));
    const width=Math.max(1,Math.min(maxWidth,maxHeight*ratio));
    mediaWrap.style.width=Math.round(width)+'px';
    mediaWrap.style.height=Math.round(width/ratio)+'px';
    mediaWrap.style.aspectRatio=video.videoWidth+' / '+video.videoHeight;
    frame.classList.toggle('is-portrait',ratio<.92);
    frame.classList.toggle('is-landscape',ratio>1.12);
    frame.classList.add('is-sized');
  };
  video.crossOrigin='anonymous';video.playsInline=true;video.controls=false;video.src=src;
  const togglePlayback=()=>video.paused?video.play().catch(()=>{}):video.pause();
  $('#playerPlay').addEventListener('click',togglePlayback);
  $('#playerCenterPlay').addEventListener('click',togglePlayback);
  $('#playerBack').addEventListener('click',()=>seekVideo(video.currentTime-5));
  $('#playerForward').addEventListener('click',()=>seekVideo(video.currentTime+5));
  $('#playerMute').addEventListener('click',()=>{video.muted=!video.muted;if(!video.muted&&video.volume===0)video.volume=.65;updatePlayerUI(video);});
  $('#playerVolume').addEventListener('input',event=>{video.volume=Number(event.target.value);video.muted=video.volume===0;updatePlayerUI(video);});
  $('#playerSpeed').addEventListener('click',()=>{
    const rates=[1,1.25,1.5,1.75,2,.75],index=rates.indexOf(video.playbackRate);
    video.playbackRate=rates[(index+1)%rates.length];updatePlayerUI(video);
  });
  $('#playerFullscreen').addEventListener('click',()=>{
    if(frame.requestFullscreen)frame.requestFullscreen();
    else if(video.webkitEnterFullscreen)video.webkitEnterFullscreen();
  });
  mediaWrap.addEventListener('dblclick',event=>{if(!event.target.closest('.player-controlbar,.player-center-play')&&frame.requestFullscreen)frame.requestFullscreen();});
  video.addEventListener('click',togglePlayback);
  video.addEventListener('error',()=>{
    frame.classList.remove('is-loading','is-playing','is-buffering');frame.classList.add('has-error');
    const loading=$('#playerLoading');if(loading)loading.innerHTML='<span>Не удалось загрузить видео</span>';
    msg('#guestMessage','Не удалось загрузить видео. Проверьте доступ к файлу и CORS настройки хранилища.',true);
  },{once:true});
  const setReady=()=>{
    frame.classList.remove('is-loading','is-buffering');frame.classList.add('is-ready');
    fitVideoToStage();renderComments(review?.comments||[]);updatePlayerUI(video);
  };
  video.addEventListener('loadedmetadata',setReady);
  video.addEventListener('loadeddata',setReady,{once:true});
  video.addEventListener('waiting',()=>{if(!video.paused)frame.classList.add('is-buffering');});
  video.addEventListener('playing',()=>frame.classList.remove('is-buffering','is-loading'));
  video.addEventListener('timeupdate',()=>updatePlayerUI(video));
  video.addEventListener('durationchange',()=>{fitVideoToStage();updatePlayerUI(video);});
  video.addEventListener('play',()=>{frame.classList.add('is-playing');updatePlayerUI(video);});
  video.addEventListener('pause',()=>{frame.classList.remove('is-playing');updatePlayerUI(video);});
  video.addEventListener('ended',()=>{frame.classList.remove('is-playing');updatePlayerUI(video);});
  const timeline=$('#videoTimeline');
  const seekFromPointer=event=>{
    if(!Number.isFinite(video.duration)||video.duration<=0)return;
    const rect=timeline.getBoundingClientRect();
    const pct=Math.min(1,Math.max(0,(event.clientX-rect.left)/Math.max(1,rect.width)));
    seekVideo(pct*video.duration);
  };
  timeline.addEventListener('click',event=>{
    const marker=event.target.closest('[data-seek]');
    if(marker){event.preventDefault();event.stopPropagation();seekVideo(marker.dataset.seek);return;}
    seekFromPointer(event);
  });
  timeline.addEventListener('keydown',event=>{
    if(['ArrowRight','ArrowLeft','Home','End'].includes(event.key)){
      event.preventDefault();
      if(event.key==='Home')seekVideo(0);
      else if(event.key==='End'&&Number.isFinite(video.duration))seekVideo(video.duration);
      else seekVideo(video.currentTime+(event.key==='ArrowRight'?5:-5));
    }
  });
  if(!stage.dataset.seekBound){
    stage.addEventListener('click',event=>{const marker=event.target.closest('.note-jump');if(marker)seekVideo(marker.dataset.seek);});
    stage.dataset.seekBound='true';
  }
  stage._playerResizeObserver=new ResizeObserver(fitVideoToStage);
  stage._playerResizeObserver.observe(surface);
  requestAnimationFrame(()=>{fitVideoToStage();renderComments(review?.comments||[]);updatePlayerUI(video);});
  return video;
}
async function loadGuest() {
  document.body.classList.add('client-review-mode');
  show('#guestView'); $('#signOutBtn').hidden=true; $('#headerCaption').textContent='Приватный просмотр';
  try {
    review=await api({action:'get_review',token}); const {project,permissions,versions,comments}=review;
    $('#guestProjectName').textContent=project.name; $('#guestClientName').textContent=project.client_name?'Клиент: '+project.client_name:'';
    $('#guestProjectStatus').hidden=false; $('#guestProjectStatus').textContent=project.status==='approved'?'Согласовано':project.status==='draft'?'Черновик':'На согласовании';
    $('#guestRole').textContent=permissions.role==='contractor'?'ПРОСМОТР ИСПОЛНИТЕЛЯ':'ПРИВАТНЫЙ ПРОСМОТР';
    $('#commentForm').hidden=!permissions.can_comment; $('#uploadPanel').hidden=!permissions.can_upload; $('#approveBtn').hidden=!permissions.can_approve||project.status==='approved';
    $('#guestActionBar').hidden=!permissions.can_approve&&!permissions.can_upload;
    $('#guestAccessHint').hidden=true;
    msg('#guestMessage','');
    const latest=versions?.[0];
    if(latest?.video_url) {
      const v=setupPlayer(latest.video_url,project.name,latest.version_number);
      $('#guestVersionLabel').textContent='Версия '+latest.version_number; $('#guestVersionDate').textContent=new Date(latest.created_at).toLocaleString('ru-RU');
      v.addEventListener('timeupdate',()=>$('#commentTime').value=v.currentTime.toFixed(1));
    } else {
      $('#guestVideoStage').innerHTML='<div class="fake-video"><div class="video-caption">TIMECODES<br><small>В этой версии проекта пока нет видео</small></div></div>';
      $('#guestVersionLabel').textContent='Нет загруженных версий'; $('#guestVersionDate').textContent='';
    }
    renderComments(comments);
    // Client feedback captures the current video frame automatically on submit.
  } catch(e) {
    $('#guestProjectName').textContent='Ссылка недействительна'; $('#guestClientName').textContent=e.message||'Ссылка истекла или была отозвана.';
    $('#guestProjectStatus').hidden=true; $('#commentForm').hidden=true; $('#uploadPanel').hidden=true; $('#guestActionBar').hidden=true;
    $('#guestAccessHint').hidden=true; msg('#guestMessage',e.message||'Не удалось открыть проект',true);
  }
}


let voiceBlob=null, voiceRecorder=null, voiceStream=null, drawingStrokes=[], drawingEnabled=false, activeStroke=null, drawingObserver=null, annotationFrameData=null;
function initClientDrawing(){
 const video=$('#guestVideoStage video'),frame=$('#guestVideoStage .player-frame');
 if(!video||!frame)return;
 drawingObserver?.disconnect();
 let canvas=$('#clientDrawingCanvas');
 if(!canvas){canvas=document.createElement('canvas');canvas.id='clientDrawingCanvas';canvas.className='client-drawing-canvas';frame.appendChild(canvas);}
 const ctx=canvas.getContext('2d');
 const resize=()=>{
  const r=video.getBoundingClientRect(),p=frame.getBoundingClientRect(),d=Math.max(1,window.devicePixelRatio||1);
  canvas.style.left=(r.left-p.left)+'px';canvas.style.top=(r.top-p.top)+'px';canvas.style.width=r.width+'px';canvas.style.height=r.height+'px';
  canvas.width=Math.max(1,Math.round(r.width*d));canvas.height=Math.max(1,Math.round(r.height*d));
  ctx.setTransform(d,0,0,d,0,0);draw();
 };
 function draw(){
  const r=canvas.getBoundingClientRect();ctx.clearRect(0,0,r.width,r.height);
  for(const stroke of drawingStrokes){const points=stroke.points||[];if(!points.length)continue;ctx.beginPath();ctx.strokeStyle=stroke.color||'#ff3b30';ctx.fillStyle=stroke.color||'#ff3b30';ctx.lineWidth=5;ctx.lineCap='round';ctx.lineJoin='round';
   if(points.length===1){ctx.arc(points[0].x*r.width,points[0].y*r.height,2.8,0,Math.PI*2);ctx.fill();continue;}
   points.forEach((point,index)=>index?ctx.lineTo(point.x*r.width,point.y*r.height):ctx.moveTo(point.x*r.width,point.y*r.height));ctx.stroke();
  }
 }
 const point=e=>{const r=canvas.getBoundingClientRect();return{x:Math.max(0,Math.min(1,(e.clientX-r.left)/Math.max(1,r.width))),y:Math.max(0,Math.min(1,(e.clientY-r.top)/Math.max(1,r.height)))}};
 canvas.onpointerdown=e=>{if(!drawingEnabled)return;e.preventDefault();e.stopPropagation();canvas.setPointerCapture(e.pointerId);activeStroke={color:'#ff3b30',points:[point(e)]};drawingStrokes.push(activeStroke);draw();};
 canvas.onpointermove=e=>{if(!drawingEnabled||!activeStroke)return;e.preventDefault();activeStroke.points.push(point(e));draw();};
 const finish=e=>{if(activeStroke){e?.preventDefault?.();activeStroke=null;}};canvas.onpointerup=finish;canvas.onpointercancel=finish;canvas.onlostpointercapture=finish;
 drawingObserver=new ResizeObserver(resize);drawingObserver.observe(video);video.addEventListener('loadedmetadata',resize);window.addEventListener('resize',resize);resize();
 const composer=$('#annotationComposer');
 const updateComposer=()=>{if(!composer)return;composer.hidden=!annotationFrameData;composer.innerHTML=annotationFrameData?'<div class="annotation-composer-row"><img class="annotation-composer-image" src="'+annotationFrameData+'" alt="Прикреплённый кадр"><div class="annotation-composer-meta"><strong>Кадр прикреплён</strong><span>Снимок с вашей разметкой</span></div><button type="button" class="text-button" id="removeAnnotationFrame" aria-label="Удалить прикреплённый кадр">Удалить</button></div>':'';$('#removeAnnotationFrame')?.addEventListener('click',()=>{annotationFrameData=null;drawingStrokes=[];activeStroke=null;draw();updateComposer();});};
 $('#drawOnVideoBtn').onclick=()=>{
  drawingEnabled=!drawingEnabled;canvas.classList.toggle('drawing-active',drawingEnabled);canvas.style.pointerEvents=drawingEnabled?'auto':'none';
  $('#drawOnVideoBtn').classList.toggle('active',drawingEnabled);$('#drawOnVideoBtn').textContent=drawingEnabled?'Завершить рисунок':'Рисовать на кадре';
  if(drawingEnabled){video.pause();if(video.readyState<2||!video.videoWidth){drawingEnabled=false;canvas.classList.remove('drawing-active');canvas.style.pointerEvents='none';$('#drawOnVideoBtn').classList.remove('active');$('#drawOnVideoBtn').textContent='Рисовать на кадре';msg('#guestMessage','Дождитесь загрузки кадра видео и попробуйте снова.',true);return;}
   try{const out=document.createElement('canvas'),scale=Math.min(1,640/video.videoWidth);out.width=Math.max(1,Math.round(video.videoWidth*scale));out.height=Math.max(1,Math.round(video.videoHeight*scale));out.getContext('2d').drawImage(video,0,0,out.width,out.height);annotationFrameData=out.toDataURL('image/jpeg',0.72);updateComposer();msg('#guestMessage','Режим рисования включён. Нарисуйте пометки прямо на видео.',false);}
   catch(error){drawingEnabled=false;canvas.classList.remove('drawing-active');canvas.style.pointerEvents='none';$('#drawOnVideoBtn').classList.remove('active');$('#drawOnVideoBtn').textContent='Рисовать на кадре';const reason=error?.name==='SecurityError'?'Браузер заблокировал снимок кадра из-за CORS. Перезагрузите страницу и попробуйте снова.':'Не удалось получить изображение кадра. Убедитесь, что видео загружено и остановлено.';msg('#guestMessage',reason,true);}
  }else{msg('#guestMessage','Рисунок готов. Добавьте пояснение и отправьте правку.',false);}
 };
 $('#clearDrawingBtn').onclick=()=>{drawingStrokes=[];activeStroke=null;draw();msg('#guestMessage','Рисунок очищен.',false);};
}
async function startVoiceRecording(){
 if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)throw new Error('Браузер не поддерживает запись аудио.');
 voiceStream=await navigator.mediaDevices.getUserMedia({audio:true});
 const mime=['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t))||'';
 voiceRecorder=new MediaRecorder(voiceStream,mime?{mimeType:mime}:undefined);const chunks=[];
 voiceRecorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
 voiceRecorder.onstop=()=>{voiceBlob=new Blob(chunks,{type:voiceRecorder.mimeType||'audio/webm'});const p=$('#voicePreview');p.src=URL.createObjectURL(voiceBlob);p.hidden=false;$('#voiceRecordState').textContent='Запись готова';$('#recordVoiceBtn').textContent='Перезаписать голос';voiceStream?.getTracks().forEach(t=>t.stop());voiceStream=null;};
 voiceRecorder.start();$('#recordVoiceBtn').textContent='Остановить запись';$('#voiceRecordState').textContent='Идёт запись…';
}
async function captureCurrentVideoFrame(){
 const video=$('#guestVideoStage video');
 if(!video||video.readyState<2||!video.videoWidth||!video.videoHeight)throw new Error('Дождитесь загрузки кадра видео. Скриншот не удалось создать.');
 video.pause();
 const seconds=Number(video.currentTime)||0;
 const scale=Math.min(1,1280/video.videoWidth);
 const canvas=document.createElement('canvas');
 canvas.width=Math.max(1,Math.round(video.videoWidth*scale));
 canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
 const context=canvas.getContext('2d',{alpha:false});
 if(!context)throw new Error('Браузер не поддерживает создание скриншота.');
 try{context.drawImage(video,0,0,canvas.width,canvas.height);}
 catch(error){throw new Error(error?.name==='SecurityError'?'Браузер заблокировал снимок кадра. Проверьте доступ к видео и CORS.':'Не удалось захватить кадр видео.');}
 const blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('Не удалось сформировать скриншот.')),'image/jpeg',0.82));
 if(blob.size>3*1024*1024)throw new Error('Скриншот получился слишком большим.');
 return {blob,seconds,previewUrl:URL.createObjectURL(blob)};
}
async function uploadCommentScreenshot(blob){
 const signed=await api({action:'create_comment_screenshot_url',token,size_bytes:blob.size,content_type:'image/jpeg'});
 const {error}=await db.storage.from('reelreview-videos').uploadToSignedUrl(signed.path,signed.upload_token,blob,{contentType:'image/jpeg',upsert:false});
 if(error)throw new Error('Не удалось загрузить скриншот: '+error.message);
 return signed.path;
}
function showAutomaticFramePreview(url){
 const box=$('#autoFramePreview');
 if(!box)return;
 box.hidden=false;
 box.innerHTML='<img src="'+url+'" alt="Автоматически захваченный кадр"><span>Кадр будет отправлен вместе с правкой</span>';
}
async function uploadVoiceNote(){
 if(!voiceBlob)return null;
 const mime=voiceBlob.type.includes('ogg')?'audio/ogg':voiceBlob.type.includes('mp4')?'audio/mp4':'audio/webm';
 const signed=await api({action:'create_comment_audio_url',token,size_bytes:voiceBlob.size,content_type:mime});
 const {error}=await db.storage.from('reelreview-videos').uploadToSignedUrl(signed.path,signed.upload_token,voiceBlob,{contentType:mime,upsert:false});if(error)throw error;return signed.path;
}
async function addComment(e) {
  e.preventDefault();
  const body=$('#commentBody').value.trim();
  if(voiceRecorder?.state==='recording')throw new Error('Остановите запись голоса.');
  if(!body&&!voiceBlob)return;
  const submit=e.submitter||$('#commentForm button[type="submit"]');
  if(submit)submit.disabled=true;
  let frame=null;
  try{
    msg('#guestMessage','Создаём скриншот текущего кадра…');
    frame=await captureCurrentVideoFrame();
    showAutomaticFramePreview(frame.previewUrl);
    const screenshotPath=await uploadCommentScreenshot(frame.blob);
    const audioPath=await uploadVoiceNote();
    await api({action:'add_comment',token,body,time_seconds:frame.seconds,author_name:$('#commentAuthor').value.trim()||undefined,video_version_id:review?.versions?.[0]?.id||null,audio_path:audioPath,screenshot_path:screenshotPath,annotation_data:[]});
    $('#commentBody').value='';
    voiceBlob=null;
    $('#voicePreview').hidden=true;
    $('#voicePreview').removeAttribute('src');
    $('#voiceRecordState').textContent='Голосовое сообщение не записано';
    $('#recordVoiceBtn').textContent='Записать голос';
    $('#autoFramePreview').hidden=true;
    $('#autoFramePreview').innerHTML='';
    msg('#guestMessage','Правка и скриншот отправлены.');
    if(frame?.previewUrl)URL.revokeObjectURL(frame.previewUrl);
    const refreshed=await api({action:'get_review',token});
    review=refreshed;
    renderComments(refreshed.comments);
  }catch(error){
    msg('#guestMessage',error.message||'Не удалось отправить правку.',true);
    throw error;
  }finally{
    if(submit)submit.disabled=false;
  }
}
async function approve() { await api({action:'approve',token}); msg('#guestMessage','Текущая версия принята.'); await loadGuest(); }
function duration(file) { return new Promise((resolve,reject)=>{const u=URL.createObjectURL(file),v=document.createElement('video');v.preload='metadata';v.onloadedmetadata=()=>{URL.revokeObjectURL(u);resolve(Number.isFinite(v.duration)?v.duration:null);};v.onerror=()=>{URL.revokeObjectURL(u);reject(new Error('Не удалось прочитать длительность видео'));};v.src=u;}); }
async function upload() {
  const f=$('#videoFile').files?.[0]; if(!f) throw new Error('Выберите видеофайл.');
  if(f.size>50*1024*1024) throw new Error('Файл превышает лимит 50 МиБ.');
  if(!['video/mp4','video/quicktime','video/webm','video/x-matroska'].includes(f.type)) throw new Error('Поддерживаются MP4, MOV, WebM и MKV.');
  const b=$('#uploadBtn'); b.disabled=true;
  try {
    b.textContent='Подготавливаем загрузку…'; const signed=await api({action:'create_upload_url',token,file_name:f.name,content_type:f.type,size_bytes:f.size});
    b.textContent='Загружаем видео…'; const {error}=await db.storage.from('reelreview-videos').uploadToSignedUrl(signed.path,signed.upload_token,f,{contentType:f.type,upsert:false}); if(error) throw error;
    let seconds=null; try { seconds=await duration(f); } catch {}
    await api({action:'register_version',token,path:signed.path,duration_seconds:seconds}); $('#videoFile').value=''; msg('#guestMessage','Новая версия загружена.'); await loadGuest();
  } finally { b.disabled=false; b.textContent='Загрузить версию'; }
}

$('#profileSettingsForm').addEventListener('submit',saveProfile);
$('#passwordSettingsForm').addEventListener('submit',savePassword);
$('#settingsSignOut').addEventListener('click',async()=>{await stopOwnerNotifications();await db.auth.signOut();await dashboard();});
document.addEventListener('click',async e=>{
  const item=e.target.closest('[data-nav]');
  if(!item)return;
  e.preventDefault();
  const section=item.dataset.nav;
  if(section==='settings'){
    try{await openSettings();}catch(error){console.error('Settings open failed:',error);msg('#projectMessage',error.message||'Не удалось открыть настройки.',true);}
    return;
  }
  showDashboardSection(section);
  if(section==='clients')msg('#projectMessage','Раздел клиентов пока не реализован. Список проектов доступен во вкладке «Проекты».');
});
$('#profileShortcut').addEventListener('click',openSettings);
$('#loginTab').addEventListener('click',()=>authTab('login'));
$('#signupTab').addEventListener('click',()=>authTab('signup'));
$('#authForm').addEventListener('submit',authSubmit);
$('#createProjectForm').addEventListener('submit',async e=>{try{await createProject(e);}catch(x){msg('#projectMessage',x.message,true);}});
document.addEventListener('change',async e=>{
  const checkbox=e.target.closest('[data-comment-done]');
  if(!checkbox)return;
  const card=checkbox.closest('.project-card')||activeOwnerFeedbackCard;
  const label=checkbox.closest('.owner-done-toggle');
  if(!card||!label){checkbox.checked=!checkbox.checked;return;}
  const commentId=checkbox.dataset.commentDone;
  const previous=checkbox.checked;
  checkbox.disabled=true;
  label.classList.toggle('is-saving',true);
  try{
    await api({action:'update_comment_status',project_id:card.dataset.projectId,comment_id:commentId,status:previous?'done':'open'});
    label.classList.toggle('is-done',previous);
    label.querySelector('.owner-done-label').textContent=previous?'Выполнено':'Отметить выполненным';
    msg('#projectMessage',previous?'Правка отмечена выполненной.':'Отметка о выполнении снята.');
  }catch(error){
    checkbox.checked=!previous;
    msg('#projectMessage',error.message||'Не удалось обновить статус правки.',true);
  }finally{
    checkbox.disabled=false;
    label.classList.remove('is-saving');
  }
});
function assignDroppedFile(input,file){
  if(!input||!file)return;
  try{
    const transfer=new DataTransfer();
    transfer.items.add(file);
    input.files=transfer.files;
    input.dispatchEvent(new Event('change',{bubbles:true}));
  }catch(error){
    const feedback=input.closest('.owner-upload')?.querySelector('[data-upload-feedback]');
    if(feedback){feedback.hidden=false;feedback.textContent='Перетаскивание не поддерживается этим браузером. Нажмите на область выбора файла.';feedback.classList.add('is-error');}
  }
}
document.addEventListener('change',event=>{
  const input=event.target.closest('[data-owner-file]');
  if(input)syncUploadFileUI(input);
});
document.addEventListener('dragover',event=>{
  const zone=event.target.closest('.upload-dropzone');
  if(!zone)return;
  event.preventDefault();
  zone.classList.add('is-dragover');
});
document.addEventListener('dragleave',event=>{
  const zone=event.target.closest('.upload-dropzone');
  if(zone&&!zone.contains(event.relatedTarget))zone.classList.remove('is-dragover');
});
document.addEventListener('drop',event=>{
  const zone=event.target.closest('.upload-dropzone');
  if(!zone)return;
  event.preventDefault();
  zone.classList.remove('is-dragover');
  const file=event.dataTransfer?.files?.[0];
  if(file)assignDroppedFile(zone.querySelector('[data-owner-file]'),file);
});
$('#projectList').addEventListener('click',async e=>{
  const feedbackToggle=e.target.closest('[data-owner-feedback-toggle]');
  if(feedbackToggle){
    const card=feedbackToggle.closest('.project-card');
    if(!card)return;
    const panel=card.querySelector('.owner-review');
    if(!panel.dataset.originalParent)panel.dataset.originalParent='project-card';
    if(!openOwnerFeedbackModal(card,panel))return;
    feedbackToggle.disabled=true;
    try{await refreshOwnerCard(card);await refreshOwnerUnreadNotices();}
    catch(error){msg('#projectMessage',error.message,true);}
    finally{feedbackToggle.disabled=false;}
    return;
  }
  const more=e.target.closest('[data-owner-load-more]');
  if(more){const card=more.closest('.project-card')||activeOwnerFeedbackCard,offset=Number(more.dataset.offset)||0;more.disabled=true;more.textContent='Загружаем…';try{await refreshOwnerCard(card,offset,true);}catch(error){more.disabled=false;more.textContent='Повторить загрузку';msg('#projectMessage',error.message,true);}return;}
  const archive=e.target.closest('[data-archive-project]');
  const restore=e.target.closest('[data-restore-project]');
  if(archive||restore){const card=(archive||restore).closest('.project-card');const button=archive||restore;button.disabled=true;try{const {error}=await db.from('projects').update({archived_at:archive?new Date().toISOString():null}).eq('id',card.dataset.projectId);if(error)throw error;msg('#projectMessage',archive?'Проект перемещён в архив.':'Проект восстановлен.');await loadProjects();}catch(x){msg('#projectMessage',x.message,true);button.disabled=false;}return;}
  const toggle=e.target.closest('[data-owner-toggle]');
  if(toggle){const panel=toggle.closest('.project-card').querySelector('.owner-upload');panel.hidden=!panel.hidden;toggle.querySelector('span:last-child').textContent=panel.hidden?'Загрузить версию':'Скрыть загрузку';if(!panel.hidden)panel.querySelector('[data-owner-file]')?.focus();return;}
  const r=e.target.closest('[data-revoke-link]');
  if(r){r.disabled=true;try{await api({action:'revoke_link',link_id:r.dataset.revokeLink});msg('#projectMessage','Ссылка отозвана.');await loadProjects();}catch(x){msg('#projectMessage',x.message,true);r.disabled=false;}return;}
  const uploadButton=e.target.closest('[data-owner-upload]');
  if(uploadButton){uploadButton.disabled=true;try{await uploadOwnerVersion(uploadButton);}catch(x){msg('#projectMessage',x.message,true);uploadButton.disabled=false;}return;}
  const b=e.target.closest('[data-create-link]'); if(!b)return; b.disabled=true;
  try{const created=await createLink(b);displayCreatedLink(b.closest('.project-card'),created.data);}catch(x){msg('#projectMessage',x.message,true);}finally{b.disabled=false;}
});
$('#commentForm').addEventListener('submit',async e=>{try{await addComment(e);}catch(x){msg('#guestMessage',x.message,true);}});
$('#recordVoiceBtn').addEventListener('click',async()=>{try{if(voiceRecorder?.state==='recording')voiceRecorder.stop();else await startVoiceRecording();}catch(x){msg('#guestMessage',x.message||'Не удалось записать голос.',true);}});
$('#approveBtn').addEventListener('click',async()=>{const b=$('#approveBtn');b.disabled=true;try{await approve();}catch(x){msg('#guestMessage',x.message,true);}finally{b.disabled=false;}});
$('#uploadBtn').addEventListener('click',async()=>{try{await upload();}catch(x){msg('#guestMessage',x.message,true);}});
$('#projectSearch').addEventListener('input',()=>filterProjects());
function openProjectModal(){const modal=$('#newProjectModal');modal.hidden=false;document.body.classList.add('modal-open');setTimeout(()=>$('#projectName').focus(),30);}
function closeProjectModal(){const modal=$('#newProjectModal');if(!modal)return;modal.hidden=true;document.body.classList.remove('modal-open');}
$('#newProjectShortcut').addEventListener('click',openProjectModal);
$('#closeProjectModal').addEventListener('click',closeProjectModal);
$('#cancelProjectModal').addEventListener('click',closeProjectModal);
$('#newProjectModal').addEventListener('click',e=>{if(e.target.id==='newProjectModal')closeProjectModal();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#newProjectModal').hidden)closeProjectModal();});

document.querySelectorAll('[data-filter]').forEach(button=>button.addEventListener('click',()=>{
  document.querySelectorAll('[data-filter]').forEach(item=>item.classList.toggle('active',item===button));
  filterProjects();
}));
function filterProjects(){
  const query=($('#projectSearch')?.value||'').trim().toLowerCase();
  const navSection=document.querySelector('[data-nav].active')?.dataset.nav||'projects';
  const filter=navSection==='archive'?'archived':document.querySelector('[data-filter].active')?.dataset.filter||'all';
  document.querySelectorAll('.project-card').forEach(card=>{
    const status=card.dataset.status;
    const statusMatch=filter==='all'?status!=='archived':filter==='archived'?status==='archived':(filter==='approved'&&status==='approved')||(filter==='review'&&status==='review')||(filter==='changes'&&status==='changes');
    card.hidden=!(statusMatch&&(card.dataset.search||'').includes(query));
  });
  const visible=[...document.querySelectorAll('.project-card')].filter(card=>!card.hidden).length;
  const counter=$('#projectCount'); if(counter) counter.textContent=`${visible} ${visible===1?'проект':visible>=2&&visible<=4?'проекта':'проектов'}`;
}
$('#signOutBtn').addEventListener('click',async()=>{await stopOwnerNotifications();await db.auth.signOut();await dashboard();});

if(token) {
  await loadGuest();
} else {
  // Restore the saved browser session before showing the login screen.
  const {data:{session},error}=await db.auth.getSession();
  if(error) console.warn('Could not restore saved session:',error);
  if(session) {
    await dashboard();
  } else {
    show('#authView');
  }
  db.auth.onAuthStateChange((event,session)=>{
    if(event==='SIGNED_OUT') {
      show('#authView');
      $('#signOutBtn').hidden=true;
    }
  });
}

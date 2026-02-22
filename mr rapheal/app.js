// ============================================================
//  SUPABASE CONFIGURATION
// ============================================================
const SUPABASE_URL         = 'https://dkpsqmvbagapbwuugvyt.supabase.co';
const SUPABASE_ANON_KEY    = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRrcHNxbXZiYWdhcGJ3dXVndnl0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzE2NzMyNzUsImV4cCI6MjA4NzI0OTI3NX0.lLRO5PREJP0MtHeq94jaaXo87xEx34iKmQxNUQW-JJY';
const SUPABASE_SERVICE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRrcHNxbXZiYWdhcGJ3dXVndnl0Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3MTY3MzI3NSwiZXhwIjoyMDg3MjQ5Mjc1fQ.UNYJiIN-gA0vKdI4z1Wh-qk9sb6iExfORCA3ojduIEU';

// Main client — one instance, explicit storageKey, generous lock timeout
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
        storageKey:         'sb-g8examprep-auth-token', // unique, explicit key
        lockAcquireTimeout: 10000,
        detectSessionInUrl: true,
        persistSession:     true,
        autoRefreshToken:   true,
        storage:            window.localStorage,
    }
});

// Admin client — DIFFERENT storageKey so it NEVER competes for the same lock
// NOTE: Move service-key calls to a Supabase Edge Function before going public.
const sbAdmin = supabase.createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: {
        storageKey:       'sb-g8examprep-admin-token', // must differ from sb
        persistSession:   false,
        autoRefreshToken: false,
    }
});

// ============================================================
//  STATE
// ============================================================
let currentUser  = null;
let _justSignedUp = false;

const ADMIN_EMAIL    = 'admin@group8.com';
const ADMIN_PASSWORD = 'Admin123!';

function isAdminCredentials(email, password) {
    return email === ADMIN_EMAIL && password === ADMIN_PASSWORD;
}

const defaultProgress = {
    quizzesTaken: 0, accuracy: 0, timeSpent: 0, flashcards: 0, streak: 0,
    subjectPerformance: {
        maths:   { progress: 0, accuracy: 0, time: 0 },
        english: { progress: 0, accuracy: 0, time: 0 },
        cs:      { progress: 0, accuracy: 0, time: 0 }
    },
    quizHistory: [], weakTopics: [],
    chartData: { '7': [0,0,0,0,0,0,0], '30': Array(30).fill(0), '90': Array(90).fill(0) }
};
let userProgress = JSON.parse(JSON.stringify(defaultProgress));

let quizData = {};
let currentQuiz = null, currentQuestionIndex = 0, userAnswers = [];
let timerInterval, timeRemaining, selectedAnswer = null;
let currentDeck = null, currentCardIndex = 0, currentCards = [];

// ============================================================
//  AUTH STATE LISTENER
// ============================================================
let _initialSessionChecked = false;
let _appLoaded = false; // prevent _showApp running twice on fast double-fire

function _hideLoadingOverlay() {
    const overlay = document.getElementById('authLoadingOverlay');
    if (overlay) overlay.style.display = 'none';
}

sb.auth.onAuthStateChange(async (event, session) => {
    // Ignore the auto-confirm SIGNED_IN that fires right after signUp()
    if (event === 'SIGNED_IN' && _justSignedUp) return;

    if (event === 'SIGNED_OUT') {
        currentUser = null;
        _appLoaded = false;
        _hideLoadingOverlay();
        document.getElementById('mainApp').style.display = 'none';
        _showPage('login');
        return;
    }

    // INITIAL_SESSION fires once on every page load / refresh.
    // session is null  → no stored session  → show login
    // session is valid → user was logged in → restore app
    if (event === 'INITIAL_SESSION') {
        _initialSessionChecked = true;
        if (!session) {
            _hideLoadingOverlay();
            document.getElementById('mainApp').style.display = 'none';
            _showPage('login');
        } else {
            currentUser = session.user;
            await _showApp();
            _hideLoadingOverlay();
        }
        return;
    }

    // SIGNED_IN after form submission (not on initial page load)
    if (event === 'SIGNED_IN' && _initialSessionChecked && !_appLoaded) {
        currentUser = session?.user ?? null;
        if (currentUser) {
            await _showApp();
            _hideLoadingOverlay();
        }
        return;
    }

    // TOKEN_REFRESHED — keep currentUser in sync
    if (event === 'TOKEN_REFRESHED') {
        if (session?.user) {
            currentUser = session.user;
        } else {
            currentUser = null;
            _appLoaded = false;
            document.getElementById('mainApp').style.display = 'none';
            _showPage('login');
        }
        return;
    }
});

// ============================================================
//  PAGE HELPERS
// ============================================================
function _showPage(which) {
    // Hide everything first
    document.getElementById('mainApp').style.display = 'none';
    ['loginPage','registerPage'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.remove('active');
    });
    const map = { login:'loginPage', register:'registerPage' };
    const targetId = map[which] || which;
    const target = document.getElementById(targetId);
    if (target) target.classList.add('active');
}

async function _showApp() {
    if (!currentUser) { _showPage('login'); return; }
    _appLoaded = true;

    // Hide auth pages, show the main app
    ['loginPage','registerPage'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.remove('active');
    });
    document.getElementById('mainApp').style.display = 'block';

    await Promise.all([loadUserProfile(), loadUserProgressFromDB()]);
    await loadQuizHistoryFromDB();

    if (!Object.keys(quizData).length) quizData = defaultQuizData;
    initProgressChart();
    loadDashboard();
    loadQuizzes();
    loadFlashcards();
    loadProgress();

    const adminNavMobile  = document.getElementById('adminNav');
    const adminNavDesktop = document.getElementById('adminNavDesktop');
    let isAdmin = false;
    if (currentUser && currentUser.id !== 'admin') {
        const { data: profile } = await sb.from('profiles').select('role').eq('id', currentUser.id).single();
        isAdmin = profile?.role === 'admin';
    }
    if (adminNavMobile)  adminNavMobile.style.display  = isAdmin ? '' : 'none';
    if (adminNavDesktop) adminNavDesktop.style.display = isAdmin ? '' : 'none';
}

// ============================================================
//  AUTH FUNCTIONS
// ============================================================
async function signUp(username, email, password) {
    _justSignedUp = true;
    const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { username } }
    });
    if (error) { _justSignedUp = false; throw error; }

    try { await sb.auth.signOut(); } catch(e) { /* ignore */ }
    _justSignedUp = false;

    if (data?.user) {
        try {
            await sb.from('profiles').upsert({
                id: data.user.id,
                username: username.trim(),
                email: email.toLowerCase(),
                created_at: new Date().toISOString()
            });
        } catch(e) { /* non-fatal */ }
    }

    _showPage('login');
    setTimeout(() => {
        const emailField = document.getElementById('email');
        if (emailField) emailField.value = email;
        document.getElementById('password')?.focus();
    }, 100);
    showToast('✅ Account created! Please sign in to continue.', 'success');
}

async function signIn(email, password) {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
}

async function signOut() {
    try { await sb.auth.signOut(); } catch(e) { /* ignore */ }
    currentUser = null;
    _appLoaded = false;
    userProgress = JSON.parse(JSON.stringify(defaultProgress));
    quizData = {};
    currentQuiz = null; currentQuestionIndex = 0; userAnswers = [];
    if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
    currentDeck = null; currentCardIndex = 0; currentCards = [];
    closeNotifPanel();
    const so = document.getElementById('searchOverlay');
    if (so) so.classList.remove('active');
    const adminNavMobile  = document.getElementById('adminNav');
    const adminNavDesktop = document.getElementById('adminNavDesktop');
    if (adminNavMobile)  adminNavMobile.style.display  = 'none';
    if (adminNavDesktop) adminNavDesktop.style.display = 'none';
    document.getElementById('mainApp').style.display = 'none';
    _showPage('login');
}

// ============================================================
//  PROFILE
// ============================================================
async function loadUserProfile() {
    if (!currentUser) return;
    const { data } = await sb.from('profiles').select('*').eq('id', currentUser.id).single();

    const username = data?.username
        || currentUser.user_metadata?.username
        || currentUser.email?.split('@')[0]
        || 'Student';
    const role = data?.role || 'Student';

    const sName = document.querySelector('.user-details h4');
    const sRole = document.querySelector('.user-details p');
    if (sName) sName.textContent = username;
    if (sRole) sRole.textContent = role;

    const avatar = document.querySelector('.user-avatar img');
    if (avatar) {
        avatar.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(username)}&background=2E7D32&color=fff&size=128`;
        avatar.alt = username;
    }

    const welcome = document.getElementById('welcomeName');
    if (welcome) welcome.textContent = username.split(' ')[0];

    const sUsername = document.getElementById('profileUsername') || document.querySelector('#profileSettings input[type="text"]');
    const sEmail    = document.getElementById('profileEmail')    || document.querySelector('#profileSettings input[type="email"]');
    if (sUsername) sUsername.value = data?.username || username;
    if (sEmail)    sEmail.value    = data?.email || currentUser.email || '';

    if (!data) {
        await sb.from('profiles').upsert({ id: currentUser.id, username, email: currentUser.email });
    }

    const settingsAvatar = document.querySelector('.avatar-upload img');
    if (settingsAvatar) {
        settingsAvatar.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(username)}&background=2E7D32&color=fff&size=100`;
    }

    const navUserName = document.getElementById('navUserName');
    if (navUserName) navUserName.textContent = username.split(' ')[0];
    const navAvatar = document.getElementById('navAvatar');
    if (navAvatar) {
        navAvatar.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(username)}&background=2E7D32&color=fff&size=72`;
    }
}

// ============================================================
//  PROGRESS (DB)
// ============================================================
async function loadUserProgressFromDB() {
    if (!currentUser) return;
    try {
        const { data, error } = await sb.from('user_progress')
            .select('data').eq('user_id', currentUser.id).single();
        if (error && error.code !== 'PGRST116') console.warn('loadUserProgress:', error.message);
        if (data?.data) {
            userProgress = { ...JSON.parse(JSON.stringify(defaultProgress)), ...data.data };
            if (!userProgress.subjectPerformance) userProgress.subjectPerformance = defaultProgress.subjectPerformance;
            if (!userProgress.chartData) userProgress.chartData = defaultProgress.chartData;
            if (!userProgress.quizHistory) userProgress.quizHistory = [];
        }
    } catch(e) { console.warn('loadUserProgressFromDB:', e.message); }
}

async function saveUserProgress() {
    if (!currentUser || currentUser.id === 'admin') return;
    try {
        await sb.from('user_progress').upsert({
            user_id: currentUser.id,
            data: userProgress,
            updated_at: new Date().toISOString()
        }, { onConflict: 'user_id' });
    } catch(e) { console.warn('saveUserProgress:', e.message); }
}

async function loadQuizHistoryFromDB() {
    if (!currentUser || currentUser.id === 'admin') return;
    try {
        const { data, error } = await sb.from('quiz_scores')
            .select('*').eq('user_id', currentUser.id)
            .order('created_at', { ascending: false }).limit(20);
        if (error) { console.warn('loadQuizHistory:', error.message); return; }
        if (data?.length) {
            userProgress.quizHistory = data.map(i => ({
                subject: i.subject || 'maths',
                score: i.score || 0,
                title: i.quiz_title || '',
                date: timeAgo(i.created_at)
            }));
            userProgress.accuracy = Math.round(data.reduce((a,b) => a + (b.score||0), 0) / data.length);
            userProgress.quizzesTaken = Math.max(userProgress.quizzesTaken || 0, data.length);
            userProgress.streak = calcStreak(data.map(d => d.created_at));
        }
    } catch(e) { console.warn('loadQuizHistoryFromDB:', e.message); }
}

function calcStreak(isoDateArr) {
    if (!isoDateArr || !isoDateArr.length) return 0;
    const days = [...new Set(isoDateArr.map(d => new Date(d).toISOString().slice(0,10)))].sort().reverse();
    let streak = 0;
    const today     = new Date().toISOString().slice(0,10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0,10);
    if (days[0] !== today && days[0] !== yesterday) return 0;
    let checkDate = days[0] === today ? today : yesterday;
    for (const day of days) {
        if (day === checkDate) {
            streak++;
            checkDate = new Date(new Date(checkDate).getTime() - 86400000).toISOString().slice(0,10);
        } else break;
    }
    return streak;
}

async function saveQuizScore(subject, difficulty, score, correct, total, timeSecs) {
    if (!currentUser || currentUser.id === 'admin') return;
    try {
        await sb.from('quiz_scores').insert({
            user_id: currentUser.id,
            subject,
            score,
            quiz_title: currentQuiz?.title || '',
            created_at: new Date().toISOString()
        });
    } catch(e) { console.warn('saveQuizScore:', e.message); }
}

// ============================================================
//  SETTINGS (DB)
// ============================================================
async function loadUserSettings() {
    if (!currentUser || currentUser.id === 'admin') return;
    try {
        const { data, error } = await sb.from('user_settings')
            .select('*').eq('user_id', currentUser.id).single();
        if (error && error.code !== 'PGRST116') console.warn('loadUserSettings:', error.message);
        if (data?.settings) {
            const s = data.settings;
            const sl = document.getElementById('dailyGoalSlider');
            const wq = document.getElementById('weeklyQuizTarget');
            const dc = document.getElementById('dailyCardTarget');
            if (sl) { sl.value = s.daily_goal ?? 30; updateGoalValue(sl.value); }
            if (wq) wq.value = s.weekly_quizzes ?? 5;
            if (dc) dc.value = s.daily_cards ?? 20;
        }
    } catch(e) { console.warn('loadUserSettings:', e.message); }
}

async function saveGoals() {
    const daily  = parseInt(document.getElementById('dailyGoalSlider')?.value) || 30;
    const weekly = parseInt(document.getElementById('weeklyQuizTarget')?.value) || 5;
    const cards  = parseInt(document.getElementById('dailyCardTarget')?.value)  || 20;
    if (currentUser && currentUser.id !== 'admin') {
        try {
            const { error } = await sb.from('user_settings').upsert({
                user_id: currentUser.id,
                settings: { daily_goal: daily, weekly_quizzes: weekly, daily_cards: cards },
                updated_at: new Date().toISOString()
            }, { onConflict: 'user_id' });
            if (error) { showToast('Error saving goals: ' + error.message, 'error'); return; }
        } catch(e) { showToast('Error saving goals: ' + e.message, 'error'); return; }
    }
    showToast(`✅ Goals saved! Daily: ${daily} min | Quizzes/week: ${weekly} | Cards/day: ${cards}`, 'success');
}

// ============================================================
//  DOM READY — EVENT WIRING
// ============================================================
document.addEventListener('DOMContentLoaded', () => {

    document.getElementById('showRegister').addEventListener('click', e => { e.preventDefault(); _showPage('register'); });
    document.getElementById('showLogin').addEventListener('click',    e => { e.preventDefault(); _showPage('login'); });

    // Login
    document.getElementById('loginForm').addEventListener('submit', async function(e) {
        e.preventDefault();
        const btn      = this.querySelector('button[type="submit"]');
        const email    = document.getElementById('email').value.trim();
        const password = document.getElementById('password').value;

        if (isAdminCredentials(email, password)) {
            currentUser = { email, id: 'admin', isAdmin: true };
            showAdminDashboard();
            btn.disabled = false; btn.textContent = 'Sign In';
            return;
        }

        btn.disabled = true; btn.textContent = 'Signing in…';
        try { await signIn(email, password); }
        catch(err) { showToast('Login failed: ' + err.message, 'error'); }
        finally { btn.disabled = false; btn.textContent = 'Sign In'; }
    });

    // Inactivity auto-logout
    (function() {
        let lastActivity = Date.now();
        const markActive = () => { lastActivity = Date.now(); };
        ['mousemove','keydown','scroll','touchstart'].forEach(evt =>
            document.addEventListener(evt, markActive));
        setInterval(() => {
            if (currentUser && Date.now() - lastActivity > 30 * 60 * 1000) {
                signOut();
                showToast('⚠️ Session expired due to inactivity. Please log in again.', 'info');
            }
        }, 5 * 60 * 1000);
    })();

    // Register
    document.getElementById('registerForm').addEventListener('submit', async function(e) {
        e.preventDefault();
        const btn      = this.querySelector('button[type="submit"]');
        const username = document.getElementById('regUsername').value.trim();
        const email    = document.getElementById('regEmail').value.trim();
        const password = document.getElementById('regPassword').value;
        const confirm  = document.getElementById('regConfirmPassword').value;

        if (!username)            { showToast('Please enter a username.', 'error'); return; }
        if (password.length < 6)  { showToast('Password must be at least 6 characters.', 'error'); return; }
        if (confirm !== password) { showToast('Passwords do not match.', 'error'); return; }

        btn.disabled = true; btn.textContent = 'Creating account…';
        try { await signUp(username, email, password); }
        catch(err) { showToast('Registration failed: ' + err.message, 'error'); }
        finally { btn.disabled = false; btn.textContent = 'Create Account'; }
    });

    // Logout buttons
    document.querySelectorAll('#logoutHeaderBtn, .logoutHeaderBtn').forEach(b =>
        b.addEventListener('click', () => signOut()));
    document.getElementById('navLogoutBtn')?.addEventListener('click', () => signOut());

    // Search buttons
    document.getElementById('navSearchBtn')?.addEventListener('click', openSearch);
    document.getElementById('dashSearchBtn')?.addEventListener('click', openSearch);

    // Notification bells
    document.getElementById('navBellBtn')?.addEventListener('click', (e) => { e.stopPropagation(); toggleNotifPanel(); });
    document.getElementById('dashBellBtn')?.addEventListener('click', (e) => { e.stopPropagation(); toggleNotifPanel(); });

    // Keyboard shortcuts
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); openSearch(); }
        if (e.key === 'Escape') { closeSearch(); closeNotifPanel(); }
    });

    // Close notifications panel when clicking outside
    document.addEventListener('click', (e) => {
        const panel = document.getElementById('notifPanel');
        if (panel?.classList.contains('active') &&
            !panel.contains(e.target) &&
            !document.getElementById('navBellBtn')?.contains(e.target) &&
            !document.getElementById('dashBellBtn')?.contains(e.target)) {
            closeNotifPanel();
        }
    });

    // Save profile
    document.getElementById('saveProfileBtn').addEventListener('click', async () => {
        if (!currentUser) { showToast('Not logged in.', 'error'); return; }
        const username = (document.getElementById('profileUsername') || document.querySelector('#profileSettings input[type="text"]')).value.trim();
        const email    = (document.getElementById('profileEmail')    || document.querySelector('#profileSettings input[type="email"]')).value.trim();
        if (!username) { showToast('Username cannot be empty.', 'error'); return; }
        const { error } = await sb.from('profiles').upsert({ id: currentUser.id, username, email });
        if (error) { showToast('Failed to update: ' + error.message, 'error'); return; }
        showToast('✅ Profile updated!', 'success');
        await loadUserProfile();
    });

    // Navigation
    document.querySelectorAll('.nav-link').forEach(link => {
        link.addEventListener('click', function(e) {
            e.preventDefault();
            const pageId = this.dataset.page;
            if (window.innerWidth <= 768) closeMobileSidebar();
            document.querySelectorAll('.sidebar-nav li').forEach(li => li.classList.remove('active'));
            document.querySelectorAll('#desktopNavLinks li').forEach(li => li.classList.remove('active'));
            this.parentElement.classList.add('active');
            document.querySelectorAll(`.nav-link[data-page="${pageId}"]`).forEach(l => {
                l.parentElement.classList.add('active');
            });
            document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
            document.getElementById(pageId).classList.add('active');
            document.getElementById('quizInterface').style.display  = 'none';
            document.getElementById('quizResults').style.display    = 'none';
            document.getElementById('studyInterface').style.display = 'none';
            if (pageId === 'quizzes')    loadQuizzes();
            if (pageId === 'flashcards') loadFlashcards();
            if (pageId === 'progress')   loadProgress();
            if (pageId === 'dashboard')  loadDashboard();
            if (pageId === 'settings')   { loadUserSettings(); loadNotifications(); loadAppearance(); }
            if (pageId === 'admin')      loadAdminData();
        });
    });

    // Password toggle
    document.querySelectorAll('.password-toggle').forEach(btn => {
        btn.addEventListener('click', function() {
            const inp = this.previousElementSibling;
            inp.type = inp.type === 'password' ? 'text' : 'password';
            this.innerHTML = inp.type === 'password'
                ? '<i class="far fa-eye"></i>'
                : '<i class="far fa-eye-slash"></i>';
        });
    });

    // Password strength
    document.getElementById('regPassword')?.addEventListener('input', function() {
        const len = this.value.length;
        document.querySelectorAll('.strength-bar').forEach((bar, i) =>
            bar.classList.toggle('active', len > i * 2));
    });

    // Flashcard modal
    document.getElementById('createFlashcardBtn').addEventListener('click', () =>
        document.getElementById('createFlashcardModal').classList.add('active'));

    // Filters
    document.getElementById('subjectFilter')?.addEventListener('change', filterQuizzes);
    document.getElementById('difficultyFilter')?.addEventListener('change', filterQuizzes);
    document.getElementById('quizSearch')?.addEventListener('input', filterQuizzes);
    document.getElementById('progressTimeFilter')?.addEventListener('change', updateDashboardChart);
    document.getElementById('progressTimeFilterPage')?.addEventListener('change', updateProgressPageChart);

    // Flashcard filter tabs
    document.querySelectorAll('.filter-tab').forEach(tab => {
        tab.addEventListener('click', function() {
            filterDecks(this.dataset.filter);
            document.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
            this.classList.add('active');
        });
    });

    // Quiz navigation
    document.getElementById('prevBtn')?.addEventListener('click', () => {
        if (currentQuestionIndex > 0) {
            saveCurrentAnswer(); currentQuestionIndex--; loadQuestion(currentQuestionIndex);
        }
    });
    document.getElementById('nextBtn')?.addEventListener('click', () => {
        saveCurrentAnswer();
        if (currentQuestionIndex < currentQuiz.questionList.length - 1) {
            currentQuestionIndex++; loadQuestion(currentQuestionIndex);
        } else { submitQuiz(); }
    });

    // Hamburger (mobile)
    document.getElementById('hamburgerBtn').addEventListener('click', openMobileSidebar);
    document.getElementById('sidebarOverlay').addEventListener('click', closeMobileSidebar);

    // Init appearance on page load
    loadAppearance();
    loadNotifications();
});

// ============================================================
//  QUIZ FUNCTIONS
// ============================================================
function loadQuizzes() {
    const grid = document.getElementById('quizGrid');
    if (!grid) return;
    let html = '';
    for (const [subject, difficulties] of Object.entries(quizData)) {
        for (const [difficulty, quizzes] of Object.entries(difficulties)) {
            quizzes.forEach(quiz => {
                const subLabel = subject === 'maths' ? 'Mathematics' : subject === 'english' ? 'English' : 'Computer Science';
                html += `
                <div class="quiz-card" data-subject="${subject}" data-difficulty="${difficulty}">
                    <div class="quiz-header">
                        <span class="subject-badge ${subject}">${subLabel}</span>
                        <span class="difficulty-badge ${difficulty}">${difficulty.charAt(0).toUpperCase()+difficulty.slice(1)}</span>
                    </div>
                    <div class="quiz-body">
                        <h3>${quiz.title}</h3>
                        <p>${quiz.description}</p>
                        <div class="quiz-meta">
                            <span><i class="far fa-clock"></i> 15 min</span>
                            <span><i class="fas fa-question-circle"></i> ${quiz.questions} questions</span>
                        </div>
                    </div>
                    <div class="quiz-footer">
                        <button class="btn-start" onclick="startQuiz('${subject}','${difficulty}',${quiz.id})">Start Quiz</button>
                        <div class="quiz-stats"><span><i class="fas fa-users"></i> ${quiz.taken} taken</span></div>
                    </div>
                </div>`;
            });
        }
    }
    grid.innerHTML = html;
}

function filterQuizzes() {
    const subject    = document.getElementById('subjectFilter').value;
    const difficulty = document.getElementById('difficultyFilter').value;
    const search     = document.getElementById('quizSearch').value.toLowerCase();
    document.querySelectorAll('.quiz-card').forEach(card => {
        const sm = subject === 'all' || card.dataset.subject === subject;
        const dm = difficulty === 'all' || card.dataset.difficulty === difficulty;
        const qm = card.querySelector('h3').textContent.toLowerCase().includes(search);
        card.style.display = sm && dm && qm ? 'block' : 'none';
    });
}

function startQuiz(subject, difficulty, quizId) {
    const quiz = quizData[subject]?.[difficulty]?.find(q => q.id === quizId);
    if (!quiz) return;
    currentQuiz = quiz; currentQuestionIndex = 0;
    userAnswers = new Array(quiz.questionList.length).fill(null);
    selectedAnswer = null;

    document.getElementById('quizzes').classList.remove('active');
    document.getElementById('quizInterface').style.display = 'block';
    document.getElementById('quizTitle').textContent = quiz.title;
    document.getElementById('quizSubject').textContent = subject === 'maths' ? 'Mathematics' : subject === 'english' ? 'English' : 'Computer Science';
    document.getElementById('quizSubject').className = `subject-badge ${subject}`;
    document.getElementById('quizDifficulty').textContent = difficulty.charAt(0).toUpperCase()+difficulty.slice(1);
    document.getElementById('quizDifficulty').className = `difficulty-badge ${difficulty}`;
    document.getElementById('totalQuestions').textContent = quiz.questionList.length;
    loadQuestion(0);
    startTimer(15 * 60);
}

function startNewQuiz() {
    const subjects = ['maths','english','cs'], diffs = ['easy','medium','hard'];
    const s = subjects[Math.floor(Math.random()*subjects.length)];
    const d = diffs[Math.floor(Math.random()*diffs.length)];
    const qs = quizData[s][d];
    startQuiz(s, d, qs[Math.floor(Math.random()*qs.length)].id);
}

function loadQuestion(index) {
    if (!currentQuiz) return;
    const q = currentQuiz.questionList[index];
    document.getElementById('currentQuestion').textContent = index + 1;
    document.getElementById('questionProgress').style.width = ((index+1)/currentQuiz.questionList.length*100)+'%';
    document.getElementById('questionText').textContent = q.text;
    let html = '';
    q.options.forEach(opt => {
        const checked = userAnswers[index] === opt ? 'checked' : '';
        html += `<label class="option-item">
            <input type="radio" name="question" value="${opt}" ${checked} onchange="selectAnswer(this.value)">
            <span class="option-text">${opt}</span>
        </label>`;
    });
    document.getElementById('optionsContainer').innerHTML = html;
    selectedAnswer = userAnswers[index];
    document.getElementById('prevBtn').disabled = index === 0;
    document.getElementById('nextBtn').innerHTML = index === currentQuiz.questionList.length-1
        ? 'Submit <i class="fas fa-check"></i>'
        : 'Next <i class="fas fa-chevron-right"></i>';
}

function selectAnswer(answer) { selectedAnswer = answer; }
function saveCurrentAnswer() { if (selectedAnswer !== null) userAnswers[currentQuestionIndex] = selectedAnswer; }

function startTimer(seconds) {
    if (timerInterval) clearInterval(timerInterval);
    timeRemaining = seconds;
    updateTimerDisplay();
    timerInterval = setInterval(() => {
        timeRemaining--;
        updateTimerDisplay();
        if (timeRemaining <= 0) { clearInterval(timerInterval); submitQuiz(); }
    }, 1000);
}

function updateTimerDisplay() {
    const m = Math.floor(timeRemaining/60), s = timeRemaining%60;
    document.getElementById('timer').textContent = `${m}:${s.toString().padStart(2,'0')}`;
    document.getElementById('quizTimer').classList.toggle('timer-warning', timeRemaining <= 60);
}

async function submitQuiz() {
    saveCurrentAnswer();
    clearInterval(timerInterval);
    let correct = 0;
    currentQuiz.questionList.forEach((q,i) => { if (userAnswers[i] === q.correct) correct++; });
    const score = Math.round(correct / currentQuiz.questionList.length * 100);
    const timeTaken = 15*60 - timeRemaining;

    let subject = 'maths', difficulty = 'easy';
    for (const [s, diffs] of Object.entries(quizData)) {
        for (const [d, arr] of Object.entries(diffs)) {
            if (arr.some(q => q.id === currentQuiz.id)) { subject = s; difficulty = d; }
        }
    }

    userProgress.quizzesTaken++;
    userProgress.timeSpent += timeTaken / 3600;
    userProgress.quizHistory.unshift({ subject, score, date: 'Just now' });
    if (userProgress.quizHistory.length > 20) userProgress.quizHistory.pop();
    userProgress.accuracy = Math.round(userProgress.quizHistory.reduce((a,b) => a+b.score,0) / userProgress.quizHistory.length);
    const perf = userProgress.subjectPerformance[subject];
    perf.accuracy = score; perf.progress = Math.min(100, perf.progress+5);
    perf.time = (perf.time||0) + timeTaken/3600;
    const today = new Date().getDay();
    userProgress.chartData['7'][today] = score;

    await Promise.all([saveUserProgress(), saveQuizScore(subject, difficulty, score, correct, currentQuiz.questionList.length, timeTaken)]);

    document.getElementById('quizInterface').style.display = 'none';
    document.getElementById('quizResults').style.display   = 'block';
    const scoreCircle = document.getElementById('scoreCircle');
    if (scoreCircle) scoreCircle.setAttribute('stroke-dasharray', `${score}, 100`);
    const scorePerc = document.getElementById('scorePercentage');
    if (scorePerc) scorePerc.textContent = score + '%';
    const corrEl = document.getElementById('correctAnswers');
    if (corrEl) corrEl.textContent = `${correct}/${currentQuiz.questionList.length}`;
    const timeEl = document.getElementById('timeSpent');
    if (timeEl) { const m=Math.floor(timeTaken/60),s=timeTaken%60; timeEl.textContent=`${m}:${s.toString().padStart(2,'0')}`; }
    const accEl = document.getElementById('accuracy');
    if (accEl) accEl.textContent = score + '%';

    showToast(`Quiz complete! You scored ${score}%`, score >= 60 ? 'success' : 'warning');
}

function retryQuiz() {
    document.getElementById('quizResults').style.display = 'none';
    if (currentQuiz) {
        for (const [s,diffs] of Object.entries(quizData))
            for (const [d,arr] of Object.entries(diffs))
                if (arr.some(q=>q.id===currentQuiz.id)) startQuiz(s,d,currentQuiz.id);
    }
}

function backToDashboard() {
    document.getElementById('quizResults').style.display = 'none';
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.getElementById('dashboard').classList.add('active');
    document.querySelectorAll('.sidebar-nav li').forEach(li => li.classList.remove('active'));
    document.querySelector('[data-page="dashboard"]')?.parentElement.classList.add('active');
    loadDashboard();
}

// ============================================================
//  FLASHCARD FUNCTIONS
// ============================================================
function loadFlashcards() {
    const grid = document.getElementById('deckGrid');
    if (!grid) return;
    let html = '';
    for (const [subject, decks] of Object.entries(flashcardData)) {
        const label = subject === 'maths' ? 'Mathematics' : subject === 'english' ? 'English' : 'Computer Science';
        const icon  = subject === 'maths' ? 'fa-calculator' : subject === 'english' ? 'fa-book' : 'fa-laptop-code';
        decks.forEach(deck => {
            const pct = deck.mastered ? Math.round(deck.mastered / deck.cards * 100) : 0;
            html += `
            <div class="flashcard-deck" data-subject="${subject}">
                <div class="deck-header ${subject}">
                    <i class="fas ${icon}" style="font-size:2rem;margin-bottom:8px;display:block"></i>
                    <h4 style="font-size:1rem;font-weight:600;margin:0">${deck.deck}</h4>
                    <small style="opacity:0.7;font-size:0.8rem">${label}</small>
                </div>
                <div class="deck-body">
                    <div style="display:flex;justify-content:space-between;font-size:0.82rem;color:var(--text-secondary);margin-bottom:10px">
                        <span><i class="fas fa-layer-group"></i> ${deck.cards} cards</span>
                        <span><i class="fas fa-check-circle" style="color:var(--success)"></i> ${deck.mastered} mastered</span>
                        <span><i class="fas fa-clock" style="color:var(--warning)"></i> ${deck.due} due</span>
                    </div>
                    <div class="progress-bar">
                        <div class="progress" style="width:${pct}%"></div>
                    </div>
                    <small style="color:var(--text-secondary);font-size:0.78rem">${pct}% complete</small>
                </div>
                <div class="deck-footer" style="display:flex;gap:8px;padding:12px 16px;border-top:1px solid var(--border-color)">
                    <button onclick="startStudy(${deck.id},'${subject}')"
                        style="flex:1;padding:10px;background:var(--primary-color);color:white;border:none;border-radius:8px;cursor:pointer;font-weight:600;font-size:0.9rem">
                        <i class="fas fa-play"></i> Study
                    </button>
                </div>
            </div>`;
        });
    }
    grid.innerHTML = html || '<p style="text-align:center;color:var(--text-secondary);padding:40px">No decks found.</p>';
}

function filterDecks(filter) {
    document.querySelectorAll('#deckGrid .flashcard-deck').forEach(d => {
        const show = filter === 'all' || d.dataset.subject === filter;
        d.style.display = show ? '' : 'none';
    });
}

function startStudy(deckId, subject) {
    const deck = flashcardData[subject]?.find(d => d.id === deckId);
    if (!deck) { showToast('Deck not found.', 'error'); return; }
    if (!deck.cardsList || deck.cardsList.length === 0) { showToast('This deck has no cards yet.', 'error'); return; }

    currentDeck = deck;
    currentCards = [...deck.cardsList];
    currentCardIndex = 0;

    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.sidebar-nav li').forEach(li => li.classList.remove('active'));

    const si = document.getElementById('studyInterface');
    si.style.display = 'block';
    document.getElementById('studyDeckTitle').textContent = deck.deck;
    document.getElementById('totalCards').textContent = currentCards.length;
    loadStudyCard();
}

function loadStudyCard() {
    if (!currentCards.length) return;
    const card = currentCards[currentCardIndex];

    document.getElementById('cardFront').innerHTML = `<p style="font-size:1.2rem;font-weight:600;color:var(--text-primary)">${card.front}</p>`;
    document.getElementById('cardBack').innerHTML  = `<p style="font-size:1.1rem;font-weight:600;color:white">${card.back}</p>`;
    document.getElementById('currentCard').textContent = currentCardIndex + 1;

    const pct = ((currentCardIndex + 1) / currentCards.length) * 100;
    document.getElementById('cardProgress').style.width = pct + '%';

    const fc = document.getElementById('flashcard');
    fc.style.transition = 'none';
    fc.classList.remove('flipped');
    void fc.offsetWidth;
    fc.style.transition = '';
}

function flipCard() {
    document.getElementById('flashcard').classList.toggle('flipped');
}

function reviewCard(rating) {
    userProgress.flashcards++;
    saveUserProgress();
    if (currentCardIndex < currentCards.length - 1) {
        currentCardIndex++;
        loadStudyCard();
    } else {
        showToast('🎉 Deck complete! All ' + currentCards.length + ' cards reviewed.', 'success');
        closeStudy();
    }
}

function closeStudy() {
    document.getElementById('studyInterface').style.display = 'none';
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.getElementById('flashcards').classList.add('active');
    document.querySelectorAll('.sidebar-nav li').forEach(li => li.classList.remove('active'));
    const flashLink = document.querySelector('[data-page="flashcards"]');
    if (flashLink) flashLink.parentElement.classList.add('active');
    loadFlashcards();
}

function createDeck() {
    const name     = document.getElementById('deckName').value.trim();
    const subject  = document.getElementById('deckSubject').value;
    const cardsRaw = document.getElementById('deckCards').value.trim();
    if (!name) { showToast('Please enter a deck name.', 'error'); return; }
    const cardsList = cardsRaw
        ? cardsRaw.split('\n').filter(l=>l.includes('|')).map(l=>{
            const [front,back]=l.split('|');
            return { front:front.trim(), back:back?.trim()||'' };
          })
        : [];
    if (!flashcardData[subject]) flashcardData[subject]=[];
    flashcardData[subject].push({ id:Date.now(), deck:name, cards:cardsList.length, mastered:0, due:cardsList.length, box:1, cardsList });
    closeModal();
    loadFlashcards();
    showToast(`✅ Deck "${name}" created!`, 'success');
}

function closeModal() {
    document.getElementById('createFlashcardModal').classList.remove('active');
    document.getElementById('createDeckForm').reset();
}

// ============================================================
//  PROGRESS PAGE
// ============================================================
function loadProgress() {
    const perfContainer = document.getElementById('subjectPerformance');
    if (perfContainer) {
        perfContainer.innerHTML = [
            { key:'maths', label:'Mathematics' },
            { key:'english', label:'English' },
            { key:'cs', label:'Computer Science' }
        ].map(s => {
            const pct = userProgress.subjectPerformance[s.key]?.accuracy||0;
            return `<div class="subject-performance-item" data-subject="${s.key}">
                <div class="subject-label"><span class="dot ${s.key}"></span><span>${s.label}</span></div>
                <div class="subject-bar"><div class="bar" style="width:${pct}%"></div></div>
                <span class="subject-percent">${pct}%</span>
            </div>`;
        }).join('');
    }

    const histEl = document.getElementById('quizHistory');
    if (histEl) {
        if (!userProgress.quizHistory.length) {
            histEl.innerHTML = `<p style="color:var(--text-secondary);text-align:center;padding:20px 0;">Complete some quizzes and your history will appear here.</p>`;
        } else {
            histEl.innerHTML = userProgress.quizHistory.slice(0,5).map(item => `
            <div class="history-item">
                <div class="history-info">
                    <span class="history-subject ${item.subject}">${item.subject==='maths'?'Math':item.subject==='english'?'English':'CS'}</span>
                    <span class="history-score">${item.score}%</span>
                </div>
                <div class="history-bar"><div class="bar" style="width:${item.score}%"></div></div>
                <span class="history-date">${item.date}</span>
            </div>`).join('');
        }
    }

    const topicEl = document.getElementById('weakTopics');
    if (topicEl) {
        if (!userProgress.weakTopics.length) {
            topicEl.innerHTML = `<p style="color:var(--text-secondary);text-align:center;padding:20px 0;">Complete some quizzes and weak areas will appear here.</p>`;
        } else {
            topicEl.innerHTML = userProgress.weakTopics.map(t => `
            <div class="topic-card">
                <div class="topic-header">
                    <span class="topic-subject ${t.subject}">${t.subject==='maths'?'Mathematics':t.subject==='english'?'English':'Computer Science'}</span>
                    <span class="topic-difficulty ${t.difficulty}">${t.difficulty.charAt(0).toUpperCase()+t.difficulty.slice(1)}</span>
                </div>
                <h4>${t.topic}</h4>
                <div class="topic-progress">
                    <div class="progress-info"><span>Accuracy</span><span>${t.accuracy}%</span></div>
                    <div class="progress-bar"><div class="progress" style="width:${t.accuracy}%"></div></div>
                </div>
                <button class="btn-practice" onclick="startQuiz('${t.subject}','${t.difficulty}',1)">Practice Now</button>
            </div>`).join('');
        }
    }
}

// ============================================================
//  CHART
// ============================================================
let progressChart;
function initProgressChart() {
    const ctx = document.getElementById('progressChart')?.getContext('2d');
    if (!ctx) return;
    if (progressChart) progressChart.destroy();
    progressChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'],
            datasets: [{ label:'Accuracy (%)', data: userProgress.chartData['7'],
                borderColor:'#2E7D32', backgroundColor:'rgba(46,125,50,0.1)', tension:0.4, fill:true }]
        },
        options: {
            responsive:true, maintainAspectRatio:false,
            plugins:{ legend:{ display:false } },
            scales: { y:{ beginAtZero:true, max:100, grid:{color:'rgba(0,0,0,0.05)'} }, x:{grid:{display:false}} }
        }
    });
}

function updateDashboardChart() {
    const days = document.getElementById('progressTimeFilter')?.value || '7';
    if (!progressChart) return;
    const labels = days==='7' ? ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']
        : Array.from({length:parseInt(days)},(_,i)=>`Day ${i+1}`);
    progressChart.data.labels = labels;
    progressChart.data.datasets[0].data = userProgress.chartData[days] || userProgress.chartData['7'];
    progressChart.update();
}

function updateProgressPageChart() { updateDashboardChart(); }

// ============================================================
//  DASHBOARD
// ============================================================
function loadDashboard() {
    const el = (id) => document.getElementById(id);
    if (el('dashQuizzesTaken')) el('dashQuizzesTaken').textContent = userProgress.quizzesTaken || 0;
    if (el('dashAccuracy'))     el('dashAccuracy').textContent     = (userProgress.accuracy || 0) + '%';
    if (el('dashTimeSpent'))    el('dashTimeSpent').textContent    = (userProgress.timeSpent || 0).toFixed(1) + 'h';
    if (el('dashFlashcards'))   el('dashFlashcards').textContent   = userProgress.flashcards || 0;
    if (el('dashStreakValue'))   el('dashStreakValue').textContent  = userProgress.streak || 0;

    ['maths','english','cs'].forEach(subject => {
        const perf = userProgress.subjectPerformance?.[subject] || {};
        const prog = perf.progress || 0;
        const acc  = perf.accuracy || 0;
        const time = (perf.time || 0).toFixed(1);
        const s = subject;
        if (el(`${s}Progress`))    el(`${s}Progress`).textContent    = prog + '%';
        if (el(`${s}ProgressBar`)) el(`${s}ProgressBar`).style.width = prog + '%';
        if (el(`${s}Accuracy`))    el(`${s}Accuracy`).innerHTML      = `<i class="fas fa-star"></i> ${acc}% Accuracy`;
        if (el(`${s}Time`))        el(`${s}Time`).innerHTML          = `<i class="fas fa-clock"></i> ${time}h`;
    });

    const al = document.getElementById('activityList') || document.querySelector('.activity-list');
    if (al) {
        if (!userProgress.quizHistory || !userProgress.quizHistory.length) {
            al.innerHTML = `<p style="color:var(--text-secondary);text-align:center;padding:30px 0;"><i class="fas fa-clock" style="display:block;font-size:2rem;margin-bottom:10px;opacity:0.3"></i>No activity yet — start a quiz!</p>`;
        } else {
            const icons  = { maths:'fa-calculator', english:'fa-book', cs:'fa-laptop-code' };
            const labels = { maths:'Math', english:'English', cs:'CS' };
            al.innerHTML = userProgress.quizHistory.slice(0, 5).map(item => `
            <div class="activity-item">
                <div class="activity-icon ${item.subject}"><i class="fas ${icons[item.subject]||'fa-book-open'}"></i></div>
                <div class="activity-details">
                    <h4>Completed ${labels[item.subject]||item.subject} Quiz</h4>
                    <p>${item.title ? item.title + ' — ' : ''}Score: <strong>${item.score}%</strong></p>
                </div>
                <span class="activity-time">${item.date}</span>
            </div>`).join('');
        }
    }
    updateDashboardChart();
}

// ============================================================
//  SETTINGS HELPERS
// ============================================================
function showSettings(section, event) {
    if (event) event.preventDefault();
    document.querySelectorAll('.settings-sidebar li').forEach(li=>li.classList.remove('active'));
    if (event) event.target.parentElement.classList.add('active');
    document.querySelectorAll('.settings-section').forEach(s=>s.classList.remove('active'));
    document.getElementById(section+'Settings').classList.add('active');
}

function updateGoalValue(value) {
    document.getElementById('dailyGoalValue').textContent = value + ' minutes';
}

// ============================================================
//  MOBILE NAV
// ============================================================
function openMobileSidebar() {
    document.getElementById('sidebar').classList.add('mobile-open');
    document.getElementById('sidebarOverlay').classList.add('active');
    document.body.style.overflow = 'hidden';
}
function closeMobileSidebar() {
    document.getElementById('sidebar').classList.remove('mobile-open');
    document.getElementById('sidebarOverlay').classList.remove('active');
    document.body.style.overflow = '';
}

// ============================================================
//  ADMIN DATA FUNCTIONS
// ============================================================
let _adminUsersCache = [];

async function loadAdminData() {
    const usersBody  = document.getElementById('adminUsersBody');
    const scoresBody = document.getElementById('adminScoresBody');
    if (usersBody)  usersBody.innerHTML  = '<tr><td colspan="5" style="text-align:center;color:var(--text-secondary);padding:30px"><i class="fas fa-spinner fa-spin"></i> Loading…</td></tr>';
    if (scoresBody) scoresBody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-secondary);padding:30px"><i class="fas fa-spinner fa-spin"></i> Loading…</td></tr>';

    try {
        const [usersRes, scoresRes] = await Promise.all([
            sb.from('profiles').select('*').order('created_at', { ascending: false }).limit(50),
            sb.from('quiz_scores').select('*, profiles(username)').order('created_at', { ascending: false }).limit(30)
        ]);

        const allScores = scoresRes.data || [];
        const avgScore  = allScores.length
            ? Math.round(allScores.reduce((a,b) => a + (b.score||0), 0) / allScores.length)
            : 0;

        document.getElementById('adminTotalUsers').textContent    = (usersRes.data||[]).length;
        document.getElementById('adminTotalQuizzes').textContent  = allScores.length;
        document.getElementById('adminAvgScore').textContent      = avgScore + '%';
        document.getElementById('adminTotalFlash').textContent    = '—';

        _adminUsersCache = usersRes.data || [];
        renderAdminUsers(_adminUsersCache);

        if (scoresBody) {
            if (!allScores.length) {
                scoresBody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-secondary);padding:30px">No quiz activity yet.</td></tr>';
            } else {
                scoresBody.innerHTML = allScores.map(s => `
                    <tr>
                        <td>${s.profiles?.username || s.user_id?.slice(0,8) || '—'}</td>
                        <td><span class="admin-badge ${s.subject||''}">${s.subject || '—'}</span></td>
                        <td>—</td>
                        <td><strong style="color:${(s.score||0)>=60?'var(--success)':'var(--error)'}">${s.score||0}%</strong></td>
                        <td style="color:var(--text-secondary);font-size:0.85rem">${s.created_at ? new Date(s.created_at).toLocaleDateString() : '—'}</td>
                    </tr>`).join('');
            }
        }
    } catch(err) {
        if (usersBody) usersBody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--error);padding:20px"><i class="fas fa-exclamation-circle"></i> ${err.message}</td></tr>`;
    }
}

function renderAdminUsers(users) {
    const usersBody = document.getElementById('adminUsersBody');
    if (!usersBody) return;
    if (!users.length) {
        usersBody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-secondary);padding:30px">No users found.</td></tr>';
        return;
    }
    usersBody.innerHTML = users.map(u => `
        <tr>
            <td><strong>${u.username || '—'}</strong></td>
            <td style="color:var(--text-secondary)">${u.email || '—'}</td>
            <td><span class="admin-badge ${u.role === 'admin' ? 'admin' : 'student'}">${u.role || 'student'}</span></td>
            <td style="color:var(--text-secondary);font-size:0.85rem">${u.created_at ? new Date(u.created_at).toLocaleDateString() : '—'}</td>
            <td><span class="admin-badge active">Active</span></td>
        </tr>`).join('');
}

function filterAdminUsers(query) {
    const q = query.toLowerCase();
    const filtered = _adminUsersCache.filter(u =>
        (u.username||'').toLowerCase().includes(q) || (u.email||'').toLowerCase().includes(q));
    renderAdminUsers(filtered);
}

// ============================================================
//  SEARCH
// ============================================================
function openSearch() {
    const overlay = document.getElementById('searchOverlay');
    overlay.classList.add('active');
    setTimeout(() => document.getElementById('searchInput')?.focus(), 50);
    runSearch('');
}

function closeSearch(e) {
    if (e && e.target !== document.getElementById('searchOverlay')) return;
    document.getElementById('searchOverlay').classList.remove('active');
    const inp = document.getElementById('searchInput');
    if (inp) inp.value = '';
    runSearch('');
}

function navTo(pageId) {
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    const page = document.getElementById(pageId);
    if (page) page.classList.add('active');
    document.querySelectorAll('.sidebar-nav li, #desktopNavLinks li').forEach(li => li.classList.remove('active'));
    document.querySelectorAll(`.nav-link[data-page="${pageId}"]`).forEach(l => l.parentElement.classList.add('active'));
    document.getElementById('quizInterface').style.display  = 'none';
    document.getElementById('quizResults').style.display    = 'none';
    document.getElementById('studyInterface').style.display = 'none';
    if (pageId === 'dashboard')  loadDashboard();
    if (pageId === 'quizzes')    loadQuizzes();
    if (pageId === 'flashcards') loadFlashcards();
    if (pageId === 'progress')   loadProgress();
    if (pageId === 'settings')   { loadUserSettings(); loadNotifications(); loadAppearance(); }
    if (pageId === 'admin')      loadAdminData();
}

function runSearch(query) {
    const list = document.getElementById('searchResultsList');
    if (!list) return;
    const q = query.toLowerCase().trim();

    if (!q) {
        list.innerHTML = `
            <div class="search-section-label">Quick Navigation</div>
            ${[
                { page:'dashboard',  icon:'fa-home',           label:'Dashboard',  sub:'Overview & activity' },
                { page:'quizzes',    icon:'fa-question-circle', label:'Quizzes',    sub:'Practice tests' },
                { page:'flashcards', icon:'fa-layer-group',     label:'Flashcards', sub:'Study decks' },
                { page:'progress',   icon:'fa-chart-line',      label:'Progress',   sub:'Stats & analytics' },
                { page:'settings',   icon:'fa-cog',             label:'Settings',   sub:'Profile, appearance, security' },
            ].map(item => `
                <a class="search-result-item" onclick="navTo('${item.page}'); closeSearch()">
                    <div class="search-result-icon page"><i class="fas ${item.icon}"></i></div>
                    <div class="search-result-text"><strong>${item.label}</strong><small>${item.sub}</small></div>
                </a>`).join('')}`;
        return;
    }

    const results = [];
    const pages = [
        { page:'dashboard',  icon:'fa-home',           label:'Dashboard',  sub:'Overview & activity', type:'page' },
        { page:'quizzes',    icon:'fa-question-circle', label:'Quizzes',    sub:'Practice tests',      type:'page' },
        { page:'flashcards', icon:'fa-layer-group',     label:'Flashcards', sub:'Study decks',         type:'page' },
        { page:'progress',   icon:'fa-chart-line',      label:'Progress',   sub:'Stats & analytics',   type:'page' },
        { page:'settings',   icon:'fa-cog',             label:'Settings',   sub:'Profile, appearance', type:'page' },
    ];
    pages.filter(p => p.label.toLowerCase().includes(q)).forEach(p => results.push(p));

    if (typeof quizData === 'object') {
        for (const [subject, diffs] of Object.entries(quizData)) {
            for (const [diff, arr] of Object.entries(diffs)) {
                arr.filter(quiz => quiz.title.toLowerCase().includes(q) || (quiz.description||'').toLowerCase().includes(q))
                   .forEach(quiz => results.push({ type:'quiz', subject, diff, quiz }));
            }
        }
    }

    if (typeof flashcardData === 'object') {
        for (const [subject, decks] of Object.entries(flashcardData)) {
            decks.filter(d => d.deck.toLowerCase().includes(q))
                 .forEach(d => results.push({ type:'deck', subject, deck: d }));
        }
    }

    if (!results.length) {
        list.innerHTML = `<div class="search-empty"><i class="fas fa-search"></i><div>No results for "<strong>${query}</strong>"</div><small>Try searching for a quiz title, subject, or page name</small></div>`;
        return;
    }

    const subjectIcon  = { maths:'fa-calculator', english:'fa-book', cs:'fa-laptop-code' };
    const subjectLabel = { maths:'Mathematics', english:'English', cs:'Computer Science' };

    list.innerHTML = results.slice(0, 10).map(r => {
        if (r.type === 'page') {
            return `<a class="search-result-item" onclick="navTo('${r.page}'); closeSearch()">
                <div class="search-result-icon page"><i class="fas ${r.icon}"></i></div>
                <div class="search-result-text"><strong>${r.label}</strong><small>${r.sub}</small></div>
            </a>`;
        } else if (r.type === 'quiz') {
            return `<a class="search-result-item" onclick="startQuiz('${r.subject}','${r.diff}',${r.quiz.id}); closeSearch()">
                <div class="search-result-icon ${r.subject}"><i class="fas ${subjectIcon[r.subject]||'fa-book-open'}"></i></div>
                <div class="search-result-text"><strong>${r.quiz.title}</strong><small>${subjectLabel[r.subject]} · ${r.diff.charAt(0).toUpperCase()+r.diff.slice(1)} · ${r.quiz.questions} questions</small></div>
            </a>`;
        } else if (r.type === 'deck') {
            return `<a class="search-result-item" onclick="navTo('flashcards'); closeSearch()">
                <div class="search-result-icon ${r.subject}"><i class="fas ${subjectIcon[r.subject]||'fa-layer-group'}"></i></div>
                <div class="search-result-text"><strong>${r.deck.deck}</strong><small>${subjectLabel[r.subject]} · ${r.deck.cards} cards</small></div>
            </a>`;
        }
        return '';
    }).join('');
}

// ============================================================
//  NOTIFICATIONS PANEL
// ============================================================
let _notifUnread = 3;

function toggleNotifPanel() {
    document.getElementById('notifPanel').classList.toggle('active');
}

function closeNotifPanel() {
    document.getElementById('notifPanel')?.classList.remove('active');
}

function markAllNotifRead() {
    document.querySelectorAll('.notif-item').forEach(item => {
        item.classList.remove('unread');
        item.classList.add('read');
        item.querySelector('.notif-dot').style.background = 'transparent';
    });
    _notifUnread = 0;
    updateNotifBadge();
    showToast('All notifications marked as read', 'success');
}

function updateNotifBadge() {
    ['notifBadge','dashNotifBadge'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            if (_notifUnread > 0) { el.textContent = _notifUnread; el.style.display = ''; }
            else { el.style.display = 'none'; }
        }
    });
}

// ============================================================
//  HELPERS
// ============================================================
function timeAgo(iso) {
    const diff = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(diff/60000);
    if (mins < 1)  return 'Just now';
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.floor(mins/60);
    if (hrs < 24)  return `${hrs}h ago`;
    const days = Math.floor(hrs/24);
    return days < 7 ? `${days} days ago` : new Date(iso).toLocaleDateString();
}

function showToast(message, type='success') {
    const existing = document.getElementById('toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.id = 'toast';
    toast.style.cssText = `
        position:fixed;bottom:24px;right:24px;z-index:9999;
        background:${type==='error'?'#f44336':type==='warning'?'#FF9800':'#2E7D32'};
        color:#fff;padding:12px 20px;border-radius:10px;font-size:0.9rem;
        box-shadow:0 4px 20px rgba(0,0,0,0.2);max-width:360px;animation:fadeIn 0.3s ease;`;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(()=>toast.remove(), 4000);
}

// ============================================================
//  APPEARANCE — DARK MODE & FONT SIZE
// ============================================================
function previewTheme(value) {
    if (value === 'dark') {
        document.body.classList.add('dark-mode');
    } else if (value === 'light') {
        document.body.classList.remove('dark-mode');
    } else {
        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        document.body.classList.toggle('dark-mode', prefersDark);
    }
}

function previewFontSize(value) {
    document.body.classList.remove('font-small','font-medium','font-large');
    document.body.classList.add('font-' + value);
}

function saveAppearance() {
    const theme    = document.getElementById('themeSelect')?.value || 'light';
    const fontSize = document.getElementById('fontSizeSelect')?.value || 'medium';
    localStorage.setItem('g8_theme', theme);
    localStorage.setItem('g8_fontSize', fontSize);
    previewTheme(theme);
    previewFontSize(fontSize);
    showToast('✅ Appearance saved!', 'success');
}

function loadAppearance() {
    const theme    = localStorage.getItem('g8_theme') || 'light';
    const fontSize = localStorage.getItem('g8_fontSize') || 'medium';
    previewTheme(theme);
    previewFontSize(fontSize);
    const themeEl = document.getElementById('themeSelect');
    const fontEl  = document.getElementById('fontSizeSelect');
    if (themeEl) themeEl.value = theme;
    if (fontEl)  fontEl.value  = fontSize;
}

// ============================================================
//  NOTIFICATIONS SAVE
// ============================================================
function saveNotifications() {
    const prefs = {
        study: document.getElementById('notifStudy')?.checked ?? true,
        quiz:  document.getElementById('notifQuiz')?.checked  ?? true,
        flash: document.getElementById('notifFlash')?.checked ?? true,
        email: document.getElementById('notifEmail')?.checked ?? false,
    };
    localStorage.setItem('g8_notif', JSON.stringify(prefs));
    showToast('✅ Notification preferences saved!', 'success');
}

function loadNotifications() {
    const saved = JSON.parse(localStorage.getItem('g8_notif') || 'null');
    if (!saved) return;
    if (document.getElementById('notifStudy')) document.getElementById('notifStudy').checked = saved.study;
    if (document.getElementById('notifQuiz'))  document.getElementById('notifQuiz').checked  = saved.quiz;
    if (document.getElementById('notifFlash')) document.getElementById('notifFlash').checked = saved.flash;
    if (document.getElementById('notifEmail')) document.getElementById('notifEmail').checked = saved.email;
}

// ============================================================
//  PASSWORD UPDATE (Supabase)
// ============================================================
async function updatePassword() {
    const current = document.getElementById('currentPassword')?.value;
    const newPw   = document.getElementById('newPassword')?.value;
    const confirm = document.getElementById('confirmNewPassword')?.value;

    if (!current || !newPw || !confirm) { showToast('Please fill in all password fields.', 'error'); return; }
    if (newPw.length < 6) { showToast('New password must be at least 6 characters.', 'error'); return; }
    if (newPw !== confirm) { showToast('New passwords do not match.', 'error'); return; }

    try {
        await sb.auth.signInWithPassword({ email: currentUser.email, password: current });
    } catch(e) {
        showToast('Current password is incorrect.', 'error'); return;
    }

    const { error } = await sb.auth.updateUser({ password: newPw });
    if (error) {
        showToast('Failed to update password: ' + error.message, 'error');
    } else {
        document.getElementById('currentPassword').value = '';
        document.getElementById('newPassword').value = '';
        document.getElementById('confirmNewPassword').value = '';
        showToast('✅ Password updated successfully!', 'success');
    }
}

// ============================================================
//  CHANGE AVATAR
// ============================================================
function changeAvatar() {
    const name = prompt('Enter a display name for your avatar:',
        document.querySelector('.user-details h4')?.textContent || 'User');
    if (!name) return;
    const url = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=2E7D32&color=fff&size=128`;
    const sidebarAvatar  = document.querySelector('.user-avatar img');
    const settingsAvatar = document.getElementById('settingsAvatar');
    if (sidebarAvatar)  sidebarAvatar.src  = url;
    if (settingsAvatar) settingsAvatar.src = url.replace('128','100');
    showToast('✅ Avatar updated!', 'success');
}

// ============================================================
//  ADMIN DASHBOARD HELPERS
// ============================================================
function showAdminDashboard() {
    _hideLoadingOverlay();
    document.getElementById('loginPage').classList.remove('active');
    document.getElementById('registerPage').classList.remove('active');
    document.getElementById('mainApp').style.display = 'block';
    const adminNavMobile  = document.getElementById('adminNav');
    if (adminNavMobile)  adminNavMobile.style.display  = '';
    const adminNavDesktop = document.getElementById('adminNavDesktop');
    if (adminNavDesktop) adminNavDesktop.style.display = '';
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    const adminEl = document.getElementById('admin');
    if (adminEl) adminEl.classList.add('active');
    document.querySelectorAll('.sidebar-nav li, #desktopNavLinks li').forEach(li => li.classList.remove('active'));
    const adminLi  = document.getElementById('adminNav');
    if (adminLi)  adminLi.classList.add('active');
    const adminLiD = document.getElementById('adminNavDesktop');
    if (adminLiD) adminLiD.classList.add('active');
    const navName = document.getElementById('navUserName');
    if (navName) navName.textContent = 'Admin';
    loadAdminData();
}

// ============================================================
//  FORGOT PASSWORD
// ============================================================
function showForgotPasswordModal() {
    const loginEmail = document.getElementById('email')?.value?.trim();
    const fpEmail = document.getElementById('forgotPasswordEmail');
    if (fpEmail && loginEmail) fpEmail.value = loginEmail;
    document.getElementById('forgotPasswordModal').classList.add('active');
}

async function forgotPassword(e) {
    if (e) e.preventDefault();
    showForgotPasswordModal();
}

async function submitForgotPassword() {
    const email = document.getElementById('forgotPasswordEmail')?.value?.trim();
    if (!email) { showToast('Please enter your email address.', 'error'); return; }
    const btn = document.getElementById('forgotPasswordSubmitBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: window.location.href });
    if (btn) { btn.disabled = false; btn.textContent = 'Send Reset Link'; }
    if (error) {
        showToast('Error: ' + error.message, 'error');
    } else {
        document.getElementById('forgotPasswordModal').classList.remove('active');
        showToast('✅ Password reset email sent! Check your inbox.', 'success');
    }
}

// ============================================================
//  CLEAR ALL DATA
// ============================================================
async function clearAllData() {
    if (!confirm('Are you sure? This will permanently delete all your quiz history, progress, and scores. This cannot be undone.')) return;
    if (!currentUser || currentUser.id === 'admin') return;
    try {
        await Promise.all([
            sb.from('user_progress').delete().eq('user_id', currentUser.id),
            sb.from('quiz_scores').delete().eq('user_id', currentUser.id),
            sb.from('user_settings').delete().eq('user_id', currentUser.id),
        ]);
        userProgress = JSON.parse(JSON.stringify(defaultProgress));
        loadDashboard();
        loadProgress();
        showToast('✅ All data cleared successfully.', 'success');
    } catch(err) {
        showToast('Error clearing data: ' + err.message, 'error');
    }
}

// ============================================================
//  QUIZ DATA
// ============================================================
const defaultQuizData = {
    maths: {
        easy: [
            { id:1, title:'Algebra Basics', description:'Test your knowledge of basic algebraic concepts', questions:10, taken:234,
              questionList:[
                {text:'What is the value of x in 2x + 5 = 15?',options:['x = 5','x = 6','x = 7','x = 8'],correct:'x = 5'},
                {text:'Simplify: 3(x + 4) - 2x',options:['x + 12','x + 4','5x + 12','x - 12'],correct:'x + 12'},
                {text:'Solve for y: 5y - 3 = 2y + 9',options:['y = 2','y = 4','y = 6','y = 8'],correct:'y = 4'},
                {text:'What is the slope of y = 3x + 2?',options:['2','3','1','0'],correct:'3'},
                {text:'Factor: x² - 9',options:['(x-3)(x-3)','(x+3)(x+3)','(x-3)(x+3)','x(x-9)'],correct:'(x-3)(x+3)'},
                {text:'Solve: |x - 3| = 7',options:['x = 10','x = -4','x = 10 or x = -4','x = 4 or x = -10'],correct:'x = 10 or x = -4'},
                {text:'Find 2³ × 2²',options:['32','64','16','8'],correct:'32'},
                {text:'What is √144?',options:['14','12','16','10'],correct:'12'},
                {text:'Convert 0.75 to a fraction',options:['3/4','1/2','2/3','4/5'],correct:'3/4'},
                {text:'What is 15% of 200?',options:['30','25','35','20'],correct:'30'}
              ]},
            { id:2, title:'Arithmetic Fundamentals', description:'Practice the four operations', questions:10, taken:198,
              questionList:[
                {text:'What is 145 + 237?',options:['372','382','362','392'],correct:'382'},
                {text:'Subtract: 500 - 267',options:['233','243','223','253'],correct:'233'},
                {text:'Multiply: 23 × 15',options:['345','335','355','365'],correct:'345'},
                {text:'Divide: 144 ÷ 12',options:['12','14','10','16'],correct:'12'},
                {text:'What is 25 × 8?',options:['200','180','220','240'],correct:'200'},
                {text:'Remainder when 37 ÷ 5?',options:['2','3','4','1'],correct:'2'},
                {text:'Calculate: 15 + 6 × 2',options:['27','42','21','33'],correct:'27'},
                {text:'What is 3/4 + 1/4?',options:['1','2','3/8','4/8'],correct:'1'},
                {text:'LCM of 4 and 6?',options:['12','24','6','8'],correct:'12'},
                {text:'What is 20% of 150?',options:['30','25','35','20'],correct:'30'}
              ]}
        ],
        medium: [
            { id:10, title:'Quadratic Equations', description:'Solving quadratic equations and factoring', questions:10, taken:178,
              questionList:[
                {text:'Solve: x² - 5x + 6 = 0',options:['x=2 or x=3','x=-2 or x=-3','x=1 or x=6','x=-1 or x=-6'],correct:'x=2 or x=3'},
                {text:'Discriminant of x² - 4x + 4 = 0?',options:['0','4','8','-4'],correct:'0'},
                {text:'Solve 2x² + 3x - 2 = 0',options:['x=0.5 or x=-2','x=1 or x=-2','x=2 or x=-1','x=-0.5 or x=2'],correct:'x=0.5 or x=-2'},
                {text:'Factor: 2x² + 7x + 3',options:['(2x+1)(x+3)','(2x+3)(x+1)','(x+3)(2x-1)','(2x-1)(x-3)'],correct:'(2x+1)(x+3)'},
                {text:'Vertex of y = x² - 4x + 3?',options:['(2,-1)','(-2,1)','(2,1)','(-2,-1)'],correct:'(2,-1)'},
                {text:'Solve: x² = 49',options:['x=7','x=-7','x=±7','x=±49'],correct:'x=±7'},
                {text:'Maximum of y = -x² + 4?',options:['4','-4','2','0'],correct:'4'},
                {text:'Roots of x² - 1 = 0?',options:['x=±1','x=0','x=1','x=-1'],correct:'x=±1'},
                {text:'Solve: (x-2)² = 9',options:['x=5 or x=-1','x=5 or x=1','x=3 or x=-1','x=11 or x=-7'],correct:'x=5 or x=-1'},
                {text:'Sum of roots of x² - 5x + 6 = 0?',options:['5','-5','6','-6'],correct:'5'}
              ]}
        ],
        hard: [
            { id:15, title:'Calculus Intro', description:'Differentiation and integration basics', questions:10, taken:134,
              questionList:[
                {text:'Derivative of x³?',options:['3x²','3x','x²','2x³'],correct:'3x²'},
                {text:'Derivative of sin(x)?',options:['cos(x)','-cos(x)','sin(x)','-sin(x)'],correct:'cos(x)'},
                {text:'∫ 2x dx = ?',options:['x² + C','2x² + C','x + C','2 + C'],correct:'x² + C'},
                {text:'Derivative of eˣ?',options:['eˣ','xeˣ','e^(x-1)','1/eˣ'],correct:'eˣ'},
                {text:'∫ cos(x) dx = ?',options:['sin(x)+C','-sin(x)+C','cos(x)+C','-cos(x)+C'],correct:'sin(x)+C'},
                {text:'d/dx [ln(x)] = ?',options:['1/x','x','1/x²','ln(x)/x'],correct:'1/x'},
                {text:'Evaluate ∫₀² 2x dx',options:['4','2','8','1'],correct:'4'},
                {text:'d/dx [x⁴ - 3x² + 2] = ?',options:['4x³-6x','4x³-3x','x³-6x','4x²-6x'],correct:'4x³-6x'},
                {text:'d/dx [sin(2x)] = ?',options:['2cos(2x)','cos(2x)','-2cos(2x)','sin(2x)'],correct:'2cos(2x)'},
                {text:'∫ (1/x) dx = ?',options:['ln|x|+C','x·ln(x)+C','-1/x²+C','1/x²+C'],correct:'ln|x|+C'}
              ]}
        ]
    },
    english: {
        easy: [
            { id:16, title:'Grammar Basics', description:'Parts of speech and sentence structure', questions:10, taken:312,
              questionList:[
                {text:'Which is a noun?',options:['quickly','beautiful','elephant','run'],correct:'elephant'},
                {text:'Plural of "child"?',options:['childs','children','childes','child'],correct:'children'},
                {text:'Verb in: "The dog runs fast."',options:['dog','fast','runs','the'],correct:'runs'},
                {text:'Adjective in: "The tall tree fell."',options:['tree','tall','fell','the'],correct:'tall'},
                {text:'"Close the door!" is what type?',options:['declarative','interrogative','imperative','exclamatory'],correct:'imperative'},
                {text:'Subject of "She runs every morning."',options:['runs','morning','every','She'],correct:'She'},
                {text:'Which is a proper noun?',options:['city','London','river','mountain'],correct:'London'},
                {text:'Correct pronoun: "___ is going to the store."',options:['Him','Her','He','Them'],correct:'He'},
                {text:'Adverbs modify?',options:['noun','pronoun','verb, adjective, or adverb','conjunction'],correct:'verb, adjective, or adverb'},
                {text:'Conjunction in "I like cats and dogs."',options:['cats','like','and','dogs'],correct:'and'}
              ]}
        ],
        medium: [
            { id:17, title:'Reading Comprehension', description:'Understanding texts and drawing conclusions', questions:10, taken:256,
              questionList:[
                {text:'Purpose of a topic sentence?',options:['Conclude a paragraph','Introduce the main idea','Provide supporting details','Transition between ideas'],correct:'Introduce the main idea'},
                {text:'Inference means?',options:['Directly stated info','Drawing conclusions from clues','Summarizing text','Identifying theme'],correct:'Drawing conclusions from clues'},
                {text:'Author\'s purpose in a persuasive essay?',options:['To entertain','To inform','To convince','To describe'],correct:'To convince'},
                {text:'Context clues help readers?',options:['Spell correctly','Determine word meanings','Identify the author','Write better'],correct:'Determine word meanings'},
                {text:'Main idea of a text is?',options:['A supporting detail','The central point','The first sentence','The conclusion'],correct:'The central point'},
                {text:'Summarizing means?',options:['Quoting directly','Restating main points in own words','Adding opinion','Identifying devices'],correct:'Restating main points in own words'},
                {text:'Theme in literature?',options:['The plot','The central message','The setting','The character list'],correct:'The central message'},
                {text:'Cause and effect refers to?',options:['Two unrelated events','Why something happened and what resulted','Comparison of two things','A sequence of events'],correct:'Why something happened and what resulted'},
                {text:'"The sky is blue" is a?',options:['Opinion','Fact','Inference','Generalization'],correct:'Fact'},
                {text:'First person POV uses?',options:['he, she, they','you, your','I, me, my, we','it, its'],correct:'I, me, my, we'}
              ]}
        ],
        hard: [
            { id:18, title:'Literary Analysis', description:'Advanced analysis of literary works', questions:10, taken:189,
              questionList:[
                {text:'Dramatic irony?',options:['Character says opposite','Audience knows what character doesn\'t','Events turn out opposite','Characters misunderstand each other'],correct:'Audience knows what character doesn\'t'},
                {text:'A foil character?',options:['Supports protagonist','Contrasts to highlight qualities','Is the main antagonist','Appears briefly'],correct:'Contrasts to highlight qualities'},
                {text:'Denouement?',options:['Climax','Resolution after climax','Rising action','Exposition'],correct:'Resolution after climax'},
                {text:'Unreliable narrator?',options:['Cannot be fully trusted','Always tells truth','Is omniscient','Uses first person consistently'],correct:'Cannot be fully trusted'},
                {text:'Motif in literature?',options:['A one-time event','Recurring element with symbolic significance','The main conflict','Protagonist\'s flaw'],correct:'Recurring element with symbolic significance'},
                {text:'Allegory is?',options:['A direct comparison','Extended metaphor where characters represent abstract ideas','A rhyme scheme','A narrator technique'],correct:'Extended metaphor where characters represent abstract ideas'},
                {text:'Stream of consciousness?',options:['Uses only dialogue','Mimics natural flow of thoughts','Focuses on plot alone','Uses third person only'],correct:'Mimics natural flow of thoughts'},
                {text:'Purpose of a soliloquy?',options:['Speak to another character','Reveal inner thoughts to audience','Advance plot quickly','Introduce new characters'],correct:'Reveal inner thoughts to audience'},
                {text:'A round character?',options:['Has no flaws','Is two-dimensional','Is complex and develops','Appears in circular narrative'],correct:'Is complex and develops'},
                {text:'Catharsis in drama?',options:['Climax of tension','Emotional release by audience','Resolution of conflict','Opening scene'],correct:'Emotional release by audience'}
              ]}
        ]
    },
    cs: {
        easy: [
            { id:19, title:'Computer Basics', description:'Fundamental computer concepts', questions:10, taken:287,
              questionList:[
                {text:'CPU stands for?',options:['Central Processing Unit','Computer Program Unit','Central Program Utility','Core Processing Unit'],correct:'Central Processing Unit'},
                {text:'Main function of RAM?',options:['Permanent storage','Temporary memory','Processing data','Displaying graphics'],correct:'Temporary memory'},
                {text:'An operating system is?',options:['Software that manages hardware','A programming language','A web browser','A type of computer'],correct:'Software that manages hardware'},
                {text:'Which is an input device?',options:['Monitor','Printer','Keyboard','Speaker'],correct:'Keyboard'},
                {text:'"GB" in storage stands for?',options:['Gigabyte','Gigabit','Grammar Base','General Byte'],correct:'Gigabyte'},
                {text:'A browser is used for?',options:['Writing code','Browsing the internet','Creating documents','Editing photos'],correct:'Browsing the internet'},
                {text:'A mouse is used for?',options:['Typing text','Pointing and clicking','Playing sounds','Displaying images'],correct:'Pointing and clicking'},
                {text:'Software is?',options:['Physical computer parts','Programs and applications','Internet connection','Computer screen'],correct:'Programs and applications'},
                {text:'Hardware is?',options:['Programs','Physical computer parts','Internet services','Data files'],correct:'Physical computer parts'},
                {text:'A monitor is?',options:['Input device','Output device','Storage device','Processing device'],correct:'Output device'}
              ]}
        ],
        medium: [
            { id:22, title:'Programming Logic', description:'Algorithms and problem solving', questions:10, taken:156,
              questionList:[
                {text:'An algorithm is?',options:['A programming language','Step-by-step instructions to solve a problem','A type of computer','A software application'],correct:'Step-by-step instructions to solve a problem'},
                {text:'A variable is?',options:['A fixed value','A storage location with a name','A type of loop','A mathematical equation'],correct:'A storage location with a name'},
                {text:'The "if" statement does?',options:['Repeats code','Makes a decision','Defines a function','Prints output'],correct:'Makes a decision'},
                {text:'A loop is used for?',options:['Making decisions','Repeating code multiple times','Storing data','Creating variables'],correct:'Repeating code multiple times'},
                {text:'A function is?',options:['A reusable block of code','A type of variable','A mathematical operation','A programming language'],correct:'A reusable block of code'},
                {text:'Debugging is?',options:['Writing code','Finding and fixing errors','Running a program','Designing software'],correct:'Finding and fixing errors'},
                {text:'An integer is?',options:['A decimal number','A whole number','A text value','A true/false value'],correct:'A whole number'},
                {text:'A string is?',options:['A number','A sequence of characters','A boolean value','A math operation'],correct:'A sequence of characters'},
                {text:'Assignment operator (=) does?',options:['Compares values','Assigns a value to a variable','Adds numbers','Checks equality'],correct:'Assigns a value to a variable'},
                {text:'Pseudocode is?',options:['Actual code','Plain English description of code','A type of loop','A debugging tool'],correct:'Plain English description of code'}
              ]}
        ],
        hard: [
            { id:25, title:'Data Structures', description:'Arrays, linked lists, and trees', questions:10, taken:134,
              questionList:[
                {text:'An array is?',options:['Elements at contiguous memory locations','A type of loop','A function','A variable'],correct:'Elements at contiguous memory locations'},
                {text:'A linked list is?',options:['Linear structure with nodes via pointers','A type of array','A sorting algorithm','A programming language'],correct:'Linear structure with nodes via pointers'},
                {text:'A stack is?',options:['LIFO data structure','FIFO data structure','A sorting algorithm','A type of loop'],correct:'LIFO data structure'},
                {text:'A queue is?',options:['LIFO data structure','FIFO data structure','A tree structure','A graph'],correct:'FIFO data structure'},
                {text:'A tree is?',options:['A linear structure','A hierarchical structure','A circular structure','A random structure'],correct:'A hierarchical structure'},
                {text:'First element of an array?',options:['First element','Index 0','Base element','Start element'],correct:'Index 0'},
                {text:'A binary tree?',options:['Each node has at most two children','A tree with only two nodes','A sorting algorithm','A type of array'],correct:'Each node has at most two children'},
                {text:'A hash table?',options:['Maps keys to values','A type of array','A linked list','A tree structure'],correct:'Maps keys to values'},
                {text:'Time complexity of array access?',options:['O(1)','O(n)','O(log n)','O(n²)'],correct:'O(1)'},
                {text:'A graph is?',options:['A linear structure','Collection of nodes and edges','A type of array','A sorting algorithm'],correct:'Collection of nodes and edges'}
              ]}
        ]
    }
};

// ============================================================
//  FLASHCARD DATA
// ============================================================
const flashcardData = {
    maths: [
        { id:1, deck:'Algebra Formulas', cards:10, mastered:0, due:10, box:1, cardsList:[
            {front:'Quadratic formula?', back:'x = [-b ± √(b²-4ac)] / 2a'},
            {front:'Pythagorean theorem?', back:'a² + b² = c²'},
            {front:'Area of a circle?', back:'A = πr²'},
            {front:'Derivative of x²?', back:'2x'},
            {front:'Slope formula?', back:'m = (y₂-y₁)/(x₂-x₁)'},
            {front:'Area of a triangle?', back:'A = ½bh'},
            {front:'Volume of a sphere?', back:'V = ⁴⁄₃πr³'},
            {front:'Circumference of a circle?', back:'C = 2πr'},
            {front:'Area of a rectangle?', back:'A = l × w'},
            {front:'Volume of a cylinder?', back:'V = πr²h'}
        ]},
        { id:2, deck:'Geometry Theorems', cards:10, mastered:0, due:10, box:1, cardsList:[
            {front:'Sum of angles in a triangle?', back:'180°'},
            {front:'Area of a trapezoid?', back:'A = ½(a+b)h'},
            {front:'Volume of a cone?', back:'V = ⅓πr²h'},
            {front:'Volume of a pyramid?', back:'V = ⅓Bh'},
            {front:'Surface area of a cube?', back:'SA = 6s²'},
            {front:'Surface area of a sphere?', back:'SA = 4πr²'},
            {front:'Area of a parallelogram?', back:'A = base × height'},
            {front:'Exterior angle theorem?', back:'Exterior angle = sum of two non-adjacent interior angles'},
            {front:'Corresponding angles?', back:'Equal when lines are parallel'},
            {front:'Area of a sector?', back:'A = ½r²θ (θ in radians)'}
        ]},
        { id:3, deck:'Trigonometry', cards:10, mastered:0, due:10, box:1, cardsList:[
            {front:'sin θ?', back:'opposite / hypotenuse'},
            {front:'cos θ?', back:'adjacent / hypotenuse'},
            {front:'tan θ?', back:'opposite / adjacent'},
            {front:'Pythagorean identity?', back:'sin²θ + cos²θ = 1'},
            {front:'sin 30°?', back:'½'},
            {front:'cos 60°?', back:'½'},
            {front:'tan 45°?', back:'1'},
            {front:'sin(90°-θ)?', back:'cos θ'},
            {front:'Law of sines?', back:'a/sin A = b/sin B = c/sin C'},
            {front:'Law of cosines?', back:'c² = a² + b² - 2ab·cos C'}
        ]}
    ],
    english: [
        { id:4, deck:'Vocabulary', cards:10, mastered:0, due:10, box:1, cardsList:[
            {front:'What does "benevolent" mean?', back:'Kind and generous'},
            {front:'What does "malicious" mean?', back:'Intending to do harm'},
            {front:'What does "ephemeral" mean?', back:'Lasting a very short time'},
            {front:'What does "ubiquitous" mean?', back:'Present everywhere'},
            {front:'What does "ambiguous" mean?', back:'Having multiple meanings'},
            {front:'What does "tenacious" mean?', back:'Persistent and determined'},
            {front:'What does "meticulous" mean?', back:'Great attention to detail'},
            {front:'What does "candid" mean?', back:'Truthful and straightforward'},
            {front:'What does "voracious" mean?', back:'Having a huge appetite'},
            {front:'What does "zealous" mean?', back:'Showing great enthusiasm'}
        ]},
        { id:5, deck:'Grammar Rules', cards:10, mastered:0, due:10, box:1, cardsList:[
            {front:'What is a noun?', back:'A person, place, thing, or idea'},
            {front:'What is a verb?', back:'An action or state of being'},
            {front:'What is an adjective?', back:'Describes a noun'},
            {front:'What is an adverb?', back:'Describes a verb, adjective, or adverb'},
            {front:'What is a pronoun?', back:'Replaces a noun'},
            {front:'What is a preposition?', back:'Shows relationship between nouns'},
            {front:'What is a conjunction?', back:'Connects words or phrases'},
            {front:'What is an interjection?', back:'Expresses emotion'},
            {front:'What is the subject?', back:'Who or what the sentence is about'},
            {front:'What is the predicate?', back:'What the subject does or is'}
        ]},
        { id:6, deck:'Literary Terms', cards:10, mastered:0, due:10, box:1, cardsList:[
            {front:'What is a metaphor?', back:'Direct comparison without like or as'},
            {front:'What is a simile?', back:'Comparison using like or as'},
            {front:'What is personification?', back:'Giving human qualities to non-human things'},
            {front:'What is alliteration?', back:'Repetition of initial consonant sounds'},
            {front:'What is onomatopoeia?', back:'Words that imitate sounds'},
            {front:'What is hyperbole?', back:'Extreme exaggeration'},
            {front:'What is irony?', back:'Opposite of what is expected'},
            {front:'What is foreshadowing?', back:'Hints about future events'},
            {front:'What is imagery?', back:'Descriptive language for the senses'},
            {front:'What is symbolism?', back:'Object represents an idea'}
        ]}
    ],
    cs: [
        { id:7, deck:'Programming Terms', cards:10, mastered:0, due:10, box:1, cardsList:[
            {front:'What is a variable?', back:'A storage location with a name'},
            {front:'What is a function?', back:'A reusable block of code'},
            {front:'What is a loop?', back:'Repeats code multiple times'},
            {front:'What is an if statement?', back:'Makes a decision based on a condition'},
            {front:'What is an array?', back:'Collection of elements stored contiguously'},
            {front:'What is a string?', back:'A sequence of characters'},
            {front:'What is an integer?', back:'A whole number'},
            {front:'What is debugging?', back:'Finding and fixing errors'},
            {front:'What is a compiler?', back:'Translates code to machine language'},
            {front:'What is an algorithm?', back:'Step-by-step instructions to solve a problem'}
        ]},
        { id:8, deck:'Data Structures', cards:10, mastered:0, due:10, box:1, cardsList:[
            {front:'What is an array?', back:'Elements at contiguous memory locations'},
            {front:'What is a linked list?', back:'Nodes connected by pointers'},
            {front:'What is a stack?', back:'LIFO data structure'},
            {front:'What is a queue?', back:'FIFO data structure'},
            {front:'What is a tree?', back:'Hierarchical data structure'},
            {front:'What is a binary tree?', back:'Each node has at most two children'},
            {front:'What is a graph?', back:'Collection of nodes and edges'},
            {front:'What is a hash table?', back:'Maps keys to values'},
            {front:'What is a BST?', back:'Left < parent < right'},
            {front:'What is a heap?', back:'Tree satisfying heap property'}
        ]},
        { id:9, deck:'Web Technologies', cards:10, mastered:0, due:10, box:1, cardsList:[
            {front:'HTML stands for?', back:'HyperText Markup Language'},
            {front:'CSS stands for?', back:'Cascading Style Sheets'},
            {front:'JavaScript does?', back:'Adds interactivity to web pages'},
            {front:'What is a tag in HTML?', back:'Element that defines content structure'},
            {front:'What is a CSS selector?', back:'Pattern to select HTML elements'},
            {front:'What is the DOM?', back:'Document Object Model'},
            {front:'What is a URL?', back:'Uniform Resource Locator'},
            {front:'What is HTTP?', back:'Hypertext Transfer Protocol'},
            {front:'What is responsive design?', back:'Design that works on all screen sizes'},
            {front:'What is a framework?', back:'Pre-written code to build applications'}
        ]}
    ]
};

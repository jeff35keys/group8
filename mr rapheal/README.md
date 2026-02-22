G8 ExamPrep Pro — Supabase Setup and Frontend Link

Overview
- This project is a single-file frontend app at `index.html` that now includes Supabase client wiring for authentication, quiz-score persistence, and settings sync.

Quick next steps
1. Create a Supabase project at https://app.supabase.com.
2. Copy your project URL and ANON (public) key.
3. Open [index.html](index.html) and replace the placeholders `YOUR_SUPABASE_URL` and `YOUR_SUPABASE_ANON_KEY` with your values.

Required database tables and policies
- Open Supabase Studio -> SQL Editor and run the SQL below to create the tables used by the frontend.

-- quiz_scores table
CREATE TABLE public.quiz_scores (
  id bigserial primary key,
  user_id uuid not null,
  subject text,
  score integer,
  created_at timestamptz default now()
);

-- user_settings table
CREATE TABLE public.user_settings (
  user_id uuid primary key,
  settings jsonb,
  updated_at timestamptz default now()
);

-- Row-Level Security (RLS) policies (recommended)
-- Enable RLS
ALTER TABLE public.quiz_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users to insert their own quiz_scores
CREATE POLICY "Insert quiz_scores for authenticated users" ON public.quiz_scores
  FOR INSERT
  WITH CHECK (auth.role() = 'authenticated' AND auth.uid() = user_id);

-- Allow users to read their own quiz_scores
CREATE POLICY "Select own quiz_scores" ON public.quiz_scores
  FOR SELECT USING (auth.uid() = user_id);

-- Allow upsert/select of own settings
CREATE POLICY "Upsert own settings" ON public.user_settings
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

Notes about policies
- The examples above rely on Supabase's `auth.uid()` and `auth.role()` helpers. If you prefer to debug quickly, you can temporarily disable RLS, but do not do this for production.

Auth provider
- In Supabase Studio -> Authentication -> Settings, ensure "Email" sign-in is enabled (default). No server-side code required for simple email+password auth.

How frontend uses Supabase (files)
- Edit [index.html](index.html) and set `SUPABASE_URL` and `SUPABASE_ANON_KEY` near the top of the inline script.
- The frontend provides these functions:
  - `signUpUser(fullName, email, password)` — register user
  - `signInUser(email, password)` — sign in
  - `signOutUser()` — sign out
  - `saveQuizToSupabase(subject, score)` — inserts a quiz score for the logged-in user
  - `saveSettings()` — saves settings to localStorage and upserts to `user_settings` if authenticated

Testing locally
- You can open `index.html` directly in the browser (double-click) for quick UI testing. For full Supabase auth flows, serve the file over http (e.g., `npx http-server` or VS Code Live Server) because some browsers restrict auth flows when using file://.

Security
- Never commit your Supabase ANON key to a public repository.
- Use Row-Level Security policies to prevent other users reading/inserting into someone else's data.

Support
- If you want, I can:
  - Add a small setup script to auto-create tables via the Supabase REST API (requires a service role key and is not recommended from client-side code).
  - Harden RLS policies for additional cases (e.g., admin views).

Done
- After you paste your Supabase URL and ANON key into [index.html](index.html), try signing up and taking a quiz; scores will be saved to the `quiz_scores` table (if authentication succeeded).

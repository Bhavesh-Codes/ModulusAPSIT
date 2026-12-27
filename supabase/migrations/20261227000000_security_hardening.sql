-- Security hardening migration:
-- 1. Restrict storage RPCs to service_role and reject non-positive byte counts.
-- 2. Add atomic reserve_storage RPC for TOCTOU-safe quota enforcement.
-- 3. Enforce unique vote per (user_id, target_type, target_id).
-- 4. Prevent non-service-role updates to sensitive columns on public.users and public.files.
--
-- Apply via `supabase db push` or Supabase Dashboard -> SQL Editor. Safe to re-run.

CREATE OR REPLACE FUNCTION public.decrement_storage(p_user_id uuid, p_bytes bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_bytes IS NULL OR p_bytes <= 0 THEN
    RAISE EXCEPTION 'p_bytes must be positive';
  END IF;

  UPDATE public.users
  SET storage_used_bytes = GREATEST(0, COALESCE(storage_used_bytes, 0) - p_bytes)
  WHERE id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.increment_storage(p_user_id uuid, p_bytes bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_bytes IS NULL OR p_bytes <= 0 THEN
    RAISE EXCEPTION 'p_bytes must be positive';
  END IF;

  UPDATE public.users
  SET storage_used_bytes = COALESCE(storage_used_bytes, 0) + p_bytes
  WHERE id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_storage(p_user_id uuid, p_bytes bigint, p_max_bytes bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_bytes IS NULL OR p_bytes <= 0 OR p_max_bytes IS NULL OR p_max_bytes <= 0 THEN
    RETURN false;
  END IF;

  UPDATE public.users
  SET storage_used_bytes = COALESCE(storage_used_bytes, 0) + p_bytes
  WHERE id = p_user_id
    AND COALESCE(storage_used_bytes, 0) + p_bytes <= p_max_bytes;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.decrement_storage(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.increment_storage(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_storage(uuid, bigint, bigint) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.decrement_storage(uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_storage(uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_storage(uuid, bigint, bigint) TO service_role;

CREATE UNIQUE INDEX IF NOT EXISTS votes_user_target_unique_idx
  ON public.votes (user_id, target_type, target_id);

CREATE OR REPLACE FUNCTION public.protect_users_sensitive_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Cannot modify role directly';
    END IF;
    IF NEW.storage_used_bytes IS DISTINCT FROM OLD.storage_used_bytes THEN
      RAISE EXCEPTION 'Cannot modify storage_used_bytes directly';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_users_sensitive_columns ON public.users;
CREATE TRIGGER trg_protect_users_sensitive_columns
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_users_sensitive_columns();

CREATE OR REPLACE FUNCTION public.protect_files_sensitive_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    IF NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
       OR NEW.r2_object_key IS DISTINCT FROM OLD.r2_object_key
       OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
       OR NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
      RAISE EXCEPTION 'Cannot modify protected file metadata directly';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_files_sensitive_columns ON public.files;
CREATE TRIGGER trg_protect_files_sensitive_columns
  BEFORE UPDATE ON public.files
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_files_sensitive_columns();

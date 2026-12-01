-- Name: user_cabang; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_cabang (
    cabang text,
    nama_lengkap text,
    jabatan text,
    email_sat text,
    nama_pt text,
    id integer NOT NULL,
    last_login_at timestamp with time zone,
    sparta_user_id text,
    employee_id text,
    is_active boolean DEFAULT true NOT NULL,
    last_provisioned_at timestamp with time zone,
    branch_code text
);


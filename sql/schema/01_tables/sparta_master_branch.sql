-- Name: sparta_master_branch; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sparta_master_branch (
    code text NOT NULL PRIMARY KEY,
    name text NOT NULL,
    address text,
    area_code text,
    is_active boolean DEFAULT true NOT NULL,
    aliases text[] DEFAULT ARRAY[]::text[] NOT NULL,
    portal_updated_at timestamp with time zone,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

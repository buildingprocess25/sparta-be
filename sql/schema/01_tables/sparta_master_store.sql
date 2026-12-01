-- Name: sparta_master_store; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sparta_master_store (
    code text NOT NULL PRIMARY KEY,
    name text NOT NULL,
    branch_code text NOT NULL,
    sub_area text,
    brand text,
    ownership_type text,
    address text,
    latitude double precision,
    longitude double precision,
    is_active boolean DEFAULT true NOT NULL,
    portal_updated_at timestamp with time zone,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

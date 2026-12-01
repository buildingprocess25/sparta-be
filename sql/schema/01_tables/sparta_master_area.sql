-- Name: sparta_master_area; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sparta_master_area (
    code text NOT NULL PRIMARY KEY,
    name text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    portal_updated_at timestamp with time zone,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

-- Name: sparta_master_sync_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sparta_master_sync_state (
    entity_key text NOT NULL PRIMARY KEY,
    last_synced_at timestamp with time zone,
    last_run_at timestamp with time zone,
    last_status text,
    last_count integer DEFAULT 0 NOT NULL,
    consecutive_failures integer DEFAULT 0 NOT NULL,
    last_error text
);

-- Name: idx_user_cabang_sparta_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_cabang_sparta_user_id ON public.user_cabang USING btree (sparta_user_id) WHERE (sparta_user_id IS NOT NULL);

-- Name: idx_user_cabang_employee_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_cabang_employee_id ON public.user_cabang USING btree (employee_id) WHERE (employee_id IS NOT NULL);

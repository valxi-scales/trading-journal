"""Offline workflow tests. Fake agent results are never production analyses."""
import base64
import copy
import io
import json
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from unittest import mock

from app import AppError, AgentsAPI, Coach, Store, api_error, create_server, metrics, normalize_trade, number, timestamp, validate_report
from coach_support import basis_report, local_answer

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM1kAAAAASUVORK5CYII=")
REPORT = {"summary": "Simulierter Testbericht, keine echte Chartanalyse.", "strengths": ["Eingaben vorhanden."], "improvements": [{"title": "Entry-Regel ergänzen", "reason": "Testdaten enthalten keine feste Regel.", "exercise": "Referenzhoch benennen."}], "checks": [{"concept": "BOS", "status": "unklar", "evidence": "Kein Chart im synthetischen Test."}], "missing": ["Strukturbestätigung"]}


def example(**overrides):
    result = {"symbol": "DEMO", "market": "Gold", "direction": "long", "status": "open", "entry": "100", "stop": "98", "target": "104", "entry_at": "2026-10-22T10:00:00", "timezone": "Europe/Vienna", "timeframe": "5m", "reason": "Synthetischer Funktionstest", "quantity": "25", "point_value": "1", "concepts": ["BOS", "Liquidity Sweep"], "currency": "USD"}
    result.update(overrides)
    return result


class TradeMathTests(unittest.TestCase):
    def test_german_and_international_numbers(self):
        self.assertEqual(number("4.167,695"), "4167.695")
        self.assertEqual(number("4,167.695"), "4167.695")
        self.assertEqual(number("25,50"), "25.50")
        for invalid in ["NaN", "Infinity", "-Infinity", "abc", "1e20"]:
            with self.assertRaises(AppError): number(invalid)

    def test_gold_example_rr(self):
        trade = normalize_trade(example(entry="4167.695", stop="4149.306", target="4197.553", quantity="", point_value=""))
        self.assertAlmostEqual(metrics(trade)["planned_rr"], 1.6237)

    def test_long_full_close_net(self):
        trade = normalize_trade(example(status="closed", exit_price="104", exit_at="2026-10-22T11:00", fees="0"))
        m = metrics(trade)
        self.assertEqual((m["planned_rr"],m["original_risk"],m["net_pnl"],m["realized_r"]),(2,50,100,2))

    def test_unknown_fees_do_not_mean_zero(self):
        m = metrics(normalize_trade(example(status="closed", exit_price="104")))
        self.assertEqual(m["gross_pnl"],100)
        self.assertIsNone(m["net_pnl"])
        self.assertIsNone(m["realized_r"])

    def test_open_pnl_not_counted(self):
        m = metrics(normalize_trade(example(realized_pnl="50", pnl_basis="net")))
        self.assertIsNone(m["net_pnl"])

    def test_unknown_pnl_basis_not_guessed(self):
        trade = normalize_trade(example(status="closed", realized_pnl="50", pnl_basis="unknown", fees="0"))
        self.assertIsNone(metrics(trade)["net_pnl"])

    def test_reported_net_does_not_subtract_fees_twice(self):
        m = metrics(normalize_trade(example(status="closed", realized_pnl="90", pnl_basis="net", fees="10")))
        self.assertEqual(m["net_pnl"],90)

    def test_short_trade(self):
        m = metrics(normalize_trade(example(direction="short", entry="100", stop="102", target="96", status="closed", exit_price="96", fees="2")))
        self.assertEqual(m["net_pnl"],98)
        self.assertEqual(m["realized_r"],1.96)

    def test_invalid_levels(self):
        for changes in [{"stop":"100"},{"stop":"101"},{"target":"99"},{"quantity":"-5"},{"fees":"-1"}]:
            with self.assertRaises(AppError): normalize_trade(example(**changes))

    def test_timezones_and_dst(self):
        self.assertTrue(timestamp("2026-10-22T10:00","Europe/Vienna").endswith("+02:00"))
        with self.assertRaises(AppError): timestamp("2026-10-25T02:30","Europe/Vienna")
        with self.assertRaises(AppError): timestamp("2026-03-29T02:30","Europe/Vienna")
        with self.assertRaises(AppError): normalize_trade(example(exit_at="2026-10-22T09:00"))

    def test_partial_exits_aggregate(self):
        exits = [{"price":"102","quantity":"10","at":"2026-10-22T10:30"},{"price":"104","quantity":"15","at":"2026-10-22T11:00"}]
        t = normalize_trade(example(partial_exits=exits,fees="3"))
        self.assertEqual(t["status"],"closed")
        self.assertEqual(metrics(t)["net_pnl"],77)
        t = normalize_trade(example(partial_exits=exits[:1],status="closed"))
        self.assertEqual(t["status"],"open")
        self.assertIsNone(metrics(t)["net_pnl"])

    def test_partial_size_overflow(self):
        with self.assertRaises(AppError): normalize_trade(example(partial_exits=[{"price":"104","quantity":"26"}]))


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.store=Store(self.temp.name)
    def tearDown(self): self.temp.cleanup()

    def test_revision_conflict_and_audit(self):
        t=self.store.save(example())
        saved=self.store.save(example(reason="Korrigierte Begründung"),t["id"],1)
        self.assertEqual(saved["version"],2)
        with self.assertRaises(AppError): self.store.save(example(),t["id"],1)
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM audit").fetchone()[0],2)

    def test_archive_restore(self):
        t=self.store.save(example())
        self.store.archive(t["id"],True,1)
        self.assertEqual(len(self.store.list()),0)
        self.assertEqual(len(self.store.list(True)),1)
        self.store.archive(t["id"],False,2)
        self.assertEqual(len(self.store.list()),1)

    def test_images_deduplicated_and_persistent(self):
        upload={"name":"Screenshot.png","data":base64.b64encode(PNG).decode()}
        t=self.store.save(example(),uploads=[upload,upload])
        self.assertEqual(len(t["images"]),1)
        reloaded=Store(self.temp.name).get(t["id"])
        self.assertEqual((self.store.uploads/reloaded["images"][0]["file"]).read_bytes(),PNG)

    def test_invalid_file_no_partial_trade(self):
        with self.assertRaises(AppError):self.store.save(example(),uploads=[{"name":"secret.svg","data":base64.b64encode(b'<svg/>').decode()}])
        self.assertEqual(self.store.list(),[])
        self.assertEqual(list(self.store.uploads.iterdir()),[])

    def test_currency_totals_are_separate(self):
        self.store.save(example(status="closed",realized_pnl="50",pnl_basis="net",currency="USD"))
        self.store.save(example(status="closed",realized_pnl="20",pnl_basis="net",currency="EUR"))
        self.store.save(example(status="closed",exit_price="104"))
        s=self.store.summary()
        self.assertEqual(s["net_by_currency"],{"USD":50,"EUR":20})
        self.assertEqual((s["closed"],s["net_known"]),(3,2))


class HTTPWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.store=Store(self.temp.name)
        self.server=create_server(self.store,0)
        self.server.coach.api_factory=FakeAgent
        self.thread=threading.Thread(target=self.server.serve_forever,daemon=True);self.thread.start()
        self.base=f"http://127.0.0.1:{self.server.server_port}"
    def tearDown(self):
        self.server.shutdown();self.server.server_close();self.temp.cleanup()
    def request(self,path,body=None,headers=None):
        h={"Content-Type":"application/json","X-Local-Token":self.server.local_token};h.update(headers or {})
        req=urllib.request.Request(self.base+path,data=json.dumps(body).encode() if body is not None else None,headers=h)
        return urllib.request.urlopen(req)
    def json(self,path,body=None,headers=None):
        with self.request(path,body,headers) as r:return json.load(r)

    def test_complete_journal_workflow(self):
        uploaded={"name":"chart.png","data":base64.b64encode(PNG).decode()}
        self.json('/api/rules',{"entry_rule":"Sweep, BOS-Schluss, Rücklauf","timezone":"Europe/Vienna","minimum_rr":"2"})
        created=self.json('/api/trades',{"trade":example(),"uploads":[uploaded]})['trade']
        self.assertEqual(created['metrics']['planned_rr'],2)
        detail=self.json('/api/trades/'+created['id'])
        closed=self.json('/api/trades/'+created['id']+'/save',{"version":1,"trade":example(status='closed',exit_price='104',exit_at='2026-10-22T11:00',fees='0')})['trade']
        self.assertEqual(closed['metrics']['net_pnl'],100)
        export=self.json('/api/export');self.assertEqual(len(export['trades']),1)
        self.assertEqual(export['trades'][0]['images'][0]['name'],'chart.png')
        with self.request('/api/backup') as response:
            zipped=zipfile.ZipFile(io.BytesIO(response.read()))
            self.assertIn('data/journal.sqlite3',zipped.namelist())
            self.assertTrue(any(name.startswith('data/screenshots/') for name in zipped.namelist()))
            self.assertFalse(any('.env' in name for name in zipped.namelist()))
        restored=Store(self.temp.name).get(created['id'])
        self.assertEqual(restored['status'],'closed')
        self.json('/api/trades/'+created['id']+'/archive',{"version":2,"archived":True})
        self.assertEqual(self.json('/api/state')['summary']['total'],0)
        self.json('/api/trades/'+created['id']+'/archive',{"version":3,"archived":False})
        self.assertEqual(self.json('/api/state')['summary']['total'],1)

    def test_sensitive_files_not_served(self):
        for path in ['/.env.local','/app.py','/data/journal.sqlite3','/static/../.env.local']:
            with self.assertRaises(urllib.error.HTTPError) as error:self.request(path)
            self.assertEqual(error.exception.code,404)

    def test_cross_site_and_missing_token(self):
        for headers in [{"X-Local-Token":"wrong"},{"Origin":"https://other.example"},{"Host":"evil.example"}]:
            with self.assertRaises(urllib.error.HTTPError) as error:self.request('/api/trades',{"trade":example()},headers)
            self.assertEqual(error.exception.code,403)
        self.assertEqual(self.store.list(),[])

    def test_quota_does_not_lose_trade(self):
        class Quota(FakeAgent):
            def run(self,*args):raise api_error({'code':'insufficient_quota'})
        self.server.coach.api_factory=Quota
        t=self.json('/api/trades',{"trade":example()})['trade']
        self.store.set_setting('connection',{'state':'quota'})
        jid=self.json('/api/analyze',{'trade_id':t['id']})['job_id']
        for _ in range(100):
            job=self.store.job(jid)
            if job['status']!='running':break
            time.sleep(.01)
        self.assertEqual(job['error_code'],'quota')
        self.assertEqual(len(self.store.list()),1)

    def test_local_coach_and_basis_workflow_persist(self):
        t=self.json('/api/trades',{'trade':example()})['trade']
        self.store.set_setting('connection',{'state':'quota'})
        basis=self.json('/api/check',{'trade_id':t['id']})
        self.assertEqual(basis['source'],'local')
        self.assertIn('2:1',basis['report']['checks'][0]['evidence'])
        job=self.json('/api/chat',{'question':'Wie berechne ich CRV?', 'trade_id':t['id'], 'mode':'local'})
        result=self.json('/api/jobs/'+job['job_id'])
        self.assertEqual((result['status'],result['source']),('completed','local'))
        self.assertIn('2:1',result['answer'])
        self.assertEqual(len(self.json('/api/chat')),1)
        self.assertEqual(self.json('/api/trades/'+t['id'])['analyses'],[])
        self.assertEqual(self.store.setting('connection')['state'],'quota')
        self.assertEqual(Store(self.temp.name).jobs(kind='chat')[0]['answer'],result['answer'])
        with self.request('/api/backup') as response:
            self.assertIn('coach_support.py',zipfile.ZipFile(io.BytesIO(response.read())).namelist())

    def test_failed_ai_question_preserved_and_local_retry_works(self):
        class Quota(FakeAgent):
            def run(self,*args):raise api_error({'code':'insufficient_quota'})
        self.server.coach.api_factory=Quota
        question='Was ist der Unterschied zwischen BOS und Sweep?'
        jid=self.json('/api/chat',{'question':question,'mode':'api'})['job_id']
        for _ in range(100):
            job=self.store.job(jid)
            if job['status']!='running':break
            time.sleep(.01)
        self.assertEqual((job['status'],job['error_code']),('failed','quota'))
        self.assertEqual(self.json('/api/chat')[0]['question'],question)
        self.assertNotIn('answer',job)
        retried=self.json('/api/chat',{'question':question,'mode':'local'})['job_id']
        self.assertEqual(self.store.job(retried)['status'],'completed')
        self.assertEqual(self.store.setting('connection')['state'],'quota')

    def test_chat_input_and_permission_validation(self):
        for payload in [{'question':''},{'question':'Hallo','mode':'other'},{'question':'Hallo','trade_id':{}}, {'question':'Hallo','mode':'api','trade_id':'missing'}]:
            with self.assertRaises(urllib.error.HTTPError):self.request('/api/chat',payload)
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request('/api/chat',{'question':'BOS?'},{'X-Local-Token':'wrong'})
        self.assertEqual(error.exception.code,403)
        self.assertEqual(self.json('/api/chat'),[])


class FakeAgent:
    """Test double: no network; tests tools and persistence, not model quality."""
    def run(self,payload,on_event,on_tool):
        on_event('agent.session.created','session-test','turn-test')
        for i,name in enumerate(['get_trade_record','get_trading_rules','get_journal_summary']):
            on_tool(name,{}, {'turn_id':'turn-test','call_id':str(i)})
        return json.dumps(REPORT),'session-test','turn-test'
    def close(self,sid):return True


class AgentWorkflowTests(unittest.TestCase):
    def setUp(self):self.temp=tempfile.TemporaryDirectory();self.store=Store(self.temp.name)
    def tearDown(self):self.temp.cleanup()
    def test_full_tool_workflow_and_saved_report(self):
        trade=self.store.save(example())
        jid,_=self.store.new_job(trade)
        Coach(self.store,FakeAgent).run(jid,trade)
        job=self.store.job(jid)
        self.assertEqual(job['status'],'completed')
        self.assertEqual(len(job['tool_log']),3)
        self.assertTrue(job['cleanup_complete'])
        self.assertEqual(job['report'],REPORT)
        self.assertEqual(Store(self.temp.name).job(jid)['report'],REPORT)

    def test_ai_chat_history_tools_and_selected_image(self):
        store=self.store
        prior=Coach(store).start_chat('Was ist ein BOS?', mode='local')
        trade=store.save(example(),uploads=[{'name':'test.png','data':base64.b64encode(PNG).decode()}])
        captured=[]
        class ChatAgent(FakeAgent):
            def run(self,payload,on_event,on_tool):
                captured.append(payload)
                super().run(payload,on_event,on_tool)
                return 'Synthetische Coach-Antwort, kein Modelltest.','s','t'
        jid,_=store.new_job(trade,kind='chat',question='Und bei diesem Trade?',mode='api')
        Coach(store,ChatAgent).run(jid,trade,'Und bei diesem Trade?')
        job=store.job(jid)
        self.assertEqual((job['status'],job['source']),('completed','openai'))
        self.assertEqual(len(job['tool_log']),3)
        self.assertTrue(job['cleanup_complete'])
        self.assertNotIn('text',captured[0]['agent'])
        self.assertIn('Was ist ein BOS?',captured[0]['input'])
        self.assertEqual(len(captured[0]['environment']['files']),1)
        self.assertEqual(store.jobs(trade['id']),[])

    def test_local_does_not_call_api_or_claim_concepts_verified(self):
        def forbidden():raise AssertionError('Local must never construct API client')
        trade=self.store.save(example())
        jid=Coach(self.store,forbidden).start_chat('BOS erklären',trade['id'],'local')
        self.assertEqual(self.store.job(jid)['source'],'local')
        report=basis_report(trade,metrics(trade),{'minimum_rr':'3'})
        self.assertEqual(next(c for c in report['checks'] if c['concept']=='BOS')['status'],'unklar')
        self.assertEqual(next(c for c in report['checks'] if c['concept']=='Dein Mindest-CRV')['status'],'nicht erfüllt')
        self.assertIn('verbindliche Entry-Regel',report['missing'])
        unknown=local_answer('Wie wird das Wetter?',None,None,{},self.store.summary())
        self.assertIn('nicht ableiten',unknown)

    def test_busy_chat_is_not_silently_dropped(self):
        self.store.new_job(kind='chat',question='Erste Frage',mode='api')
        with self.assertRaises(AppError) as error:Coach(self.store,FakeAgent).start_chat('Zweite Frage')
        self.assertEqual(error.exception.code,'busy')

    def test_quota_cache_does_not_permanently_block_new_run(self):
        self.store.set_setting('connection',{'state':'quota'})
        t=self.store.save(example())
        jid=Coach(self.store,FakeAgent).start(t['id'])
        for _ in range(100):
            job=self.store.job(jid)
            if job['status']!='running' and job.get('cleanup_complete'):break
            time.sleep(.01)
        self.assertEqual(job['status'],'completed')
        self.assertEqual(self.store.setting('connection')['state'],'ready')

    def test_missing_key_is_reported_by_connection_check(self):
        def missing():raise AppError('Schlüssel fehlt','missing_key',503)
        result=Coach(self.store,missing).check_connection()
        self.assertEqual(result['state'],'missing_key')

    def test_empty_successful_http_body_is_valid(self):
        with mock.patch('urllib.request.urlopen',return_value=io.BytesIO(b'')):
            self.assertEqual(AgentsAPI(key='test-only').request('DELETE','/agents/sessions/test'),{})

    def test_missing_tool_use_rejected(self):
        class NoTools(FakeAgent):
            def run(self,payload,on_event,on_tool):return json.dumps(REPORT),'s','t'
        t=self.store.save(example());jid,_=self.store.new_job(t)
        Coach(self.store,NoTools).run(jid,t)
        self.assertEqual(self.store.job(jid)['error_code'],'missing_tool_evidence')

    def test_agent_failure_not_success(self):
        class Quota(FakeAgent):
            def run(self,*args):raise api_error({'code':'insufficient_quota'})
        t=self.store.save(example());jid,_=self.store.new_job(t)
        Coach(self.store,Quota).run(jid,t)
        self.assertEqual(self.store.job(jid)['status'],'failed')
        self.assertEqual(self.store.setting('connection')['state'],'quota')
        self.assertEqual(self.store.get(t['id'])['entry'],'100')

    def test_interrupted_runs_not_restarted(self):
        t=self.store.save(example());jid,_=self.store.new_job(t)
        self.store.update_job(jid,session_id='saved-session')
        self.store.interrupt_jobs()
        self.assertEqual(self.store.job(jid)['status'],'interrupted')
        self.assertEqual(self.store.job(jid)['session_id'],'saved-session')

    def test_report_validation(self):
        for value in ['not json',json.dumps({}),json.dumps({**REPORT,'checks':[{'concept':'BOS','status':'WIN','evidence':'x'}]})]:
            with self.assertRaises(AppError):validate_report(value)

    def test_sse_full_function_lifecycle(self):
        events=[{'type':'agent.session.created','session':{'id':'s'}},{'type':'agent.session.requires_action','session':{'id':'s'}},{'type':'agent.session.turn.output_text.delta','delta':'old','item_id':'m'},{'type':'agent.session.turn.output_text.done','text':'complete','item_id':'m'},{'type':'agent.session.turn.completed','turn':{'id':'t','subagent_id':None}}]
        data=''.join('data: '+json.dumps(e)+'\n\n' for e in events).encode()
        class StreamClient(AgentsAPI):
            def __init__(self):self.results=[]
            def request(self,method,path,payload=None,stream=False):
                if path=='/agents/sessions':return io.BytesIO(data)
                if method=='GET':return {'required_actions':[{'type':'function_call','name':'get_trade_record','arguments':{},'turn_id':'t','call_id':'c'}]}
                self.results.append(payload);return {}
        client=StreamClient();calls=[]
        output,sid,tid=client.run({},lambda *args:None,lambda name,args,action:calls.append(name) or {'ok':True})
        self.assertEqual((output,sid,tid),('complete','s','t'))
        self.assertEqual(calls,['get_trade_record'])
        self.assertTrue(client.results[0]['events'][0]['success'])

    def test_http_quota_classification(self):
        data=io.BytesIO(json.dumps({'error':{'code':'insufficient_quota'}}).encode())
        error=urllib.error.HTTPError('https://api.openai.com',429,'quota',{},data)
        with mock.patch('urllib.request.urlopen',side_effect=error):
            with self.assertRaises(AppError) as caught:AgentsAPI(key='test-only').request('POST','/agents/sessions',{})
            self.assertEqual(caught.exception.code,'quota')


if __name__=='__main__': unittest.main(verbosity=2)

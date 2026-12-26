"""Run against localhost:43000 with Playwright and Chrome. All API calls are intercepted."""

import json
from playwright.sync_api import sync_playwright
planner=json.dumps(["deepseek","deepseek-flash"],separators=(',',':'))
original='小周推开了门。'
draft={'id':'qa','title':'临时剧本','kind':'剧本','style':'真人写实','genreMode':'drama','ratio':'9:16','source':original,'planner':planner,'rev':1,'updated':1,'assets':[],'episodes':[{'id':'ep1','title':'开门','segments':[],'partsDone':0,'partsTotal':1}],'generatedOutline':[{'title':'开门','source':original}],'questions':[],'totalParts':1,'nextPart':0,'targetEpisodes':0,'signature':'temp'}
errors=[];saved=[];calls=[]
def api(route):
 url=route.request.url
 data={'data':{},'providers':[]}
 if '/auth/status' in url:data={'authenticated':True,'username':'qa'}
 if '/providers' in url:data={'providers':[{'id':'deepseek','name':'DeepSeek','enabled':True,'chat_models':['deepseek-flash']}]}
 if '/studio-projects' in url:
  if route.request.method=='GET':data={'data':{'projects':[{'id':'qa','rev':1,'state':draft}]}}
  else:
   saved.append(route.request.post_data_json.get('studioState',{}))
   data={'data':{'stateStored':True,'studioRevision':2}}
 if '/canvas-llm' in url:
  calls.append(route.request.post_data_json['message'])
  data={'text':json.dumps({'episodes':[{'id':'ep1','title':'关门','script':'1-1、老屋 夜 内\n人物：小周\n△小周关上门。'}]},ensure_ascii=False)}
 route.fulfill(status=200,json=data)
with sync_playwright() as pw:
 browser=pw.chromium.launch(channel="chrome",headless=True)
 page=browser.new_page(viewport={'width':1440,'height':960})
 page.set_default_timeout(2800)
 page.route('**/api/**',api)
 page.on('pageerror',lambda ex:errors.append(str(ex)[:110]))
 page.on('dialog',lambda dlg:dlg.accept('关上门'))
 page.goto('http://localhost:43000/static/drama-studio.html',wait_until='networkidle')
 try:
  page.locator('button.project-card').first.click()
  page.locator('#scriptEpisodeList button').first.click()
  page.get_by_text('AI 定向修改本集',exact=True).click()
  page.wait_for_selector('#expandedBody:visible')
  assert '小周关上门' in page.locator('#expandedBody').input_value()
  assert not saved and len(calls)==1 and original in calls[0] and 'ep1' in calls[0]
  page.locator('#applyExpanded').click()
  page.wait_for_timeout(350)
  assert saved and saved[-1]['source']==original and saved[-1]['episodes'][0]['originalSource']==original
  assert '关上门' in saved[-1]['generatedOutline'][0]['source'] and saved[-1]['episodes'][0]['adaptedSourceHash']
  assert not errors
  print('PASS Chrome mocked episode preview/apply + original retained + hash stored')
 except Exception as ex:
  print('failed',str(ex)[:170],errors,len(calls),len(saved))
  raise
 finally:browser.close()

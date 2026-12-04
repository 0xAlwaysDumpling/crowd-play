import asyncio,json,os,urllib.request,urllib.error
from pathlib import Path
from mcp import ClientSession,StdioServerParameters
from mcp.client.stdio import stdio_client
root=Path.cwd();op=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def request(path,data=None):
 req=urllib.request.Request('http://127.0.0.1:8770'+path,data=None if data is None else json.dumps(data).encode(),headers={'Content-Type':'application/json'})
 try:
  with op.open(req,timeout=8) as r:return r.status,json.load(r)
 except urllib.error.HTTPError as e:return e.code,json.load(e)
async def main():
 p=StdioServerParameters(command=str(root/'.spike/sidetap-venv/bin/python'),args=[str(root/'spikes/run_sidetap_mcp.py')])
 async with stdio_client(p) as (r,w):
  async with ClientSession(r,w) as c:
   await c.initialize()
   assert (await c.call_tool('screen_info',{})).isError
   assert not (await c.call_tool('acquire_control',{})).isError
   try:
    assert request('/api/status')[1]['agent_controls']
    for path in ['/api/tap','/api/swipe','/api/type','/api/key','/api/long_press','/api/home','/api/enter']:
     code,result=request(path,{})
     assert code==409,(path,code,result)
    assert not (await c.call_tool('screen_info',{})).isError
    with op.open('http://127.0.0.1:8770/stream',timeout=5) as response:
     assert response.read(1024)
    assert request('/api/stop')[0]==200
    code,_=request('/api/control/takeover',{})
    assert code==200
    assert (await c.call_tool('screen_info',{})).isError
    assert not request('/api/status')[1]['agent_controls']
    assert not (await c.call_tool('acquire_control',{})).isError
    assert not (await c.call_tool('release_control',{})).isError
    assert not request('/api/status')[1]['agent_controls']
    print('PASS: pre-acquire denial, all 7 human input routes blocked, agent read, live stream, STOP readable, takeover revocation, release')
   finally:await c.call_tool('release_control',{})
asyncio.run(main())

// SPDX-License-Identifier: MIT
package ai.robo.diagnostics;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;
import java.util.UUID;

/** Content-free routine diagnostics. Screen/ADB payloads use a separate consented protocol. */
public final class DiagnosticSchema {
    public static final String VERSION="0.1.0";
    public static final int MAX_BYTES=16384, MAX_EVENT_BYTES=1536, MAX_EVENTS=16, MAX_QUEUED_EVENTS=64;
    public static final long MAX_SEQUENCE=9007199254740991L;
    private static final Set<String> KINDS=set("process.start","activity.resume","activity.pause","memory.trim","failure","state","performance","support");
    private static final Set<String> LABEL_FIELDS=set("operation","phase","outcome","permission");
    private static final Set<String> LABELS=set("none","unknown","startup","foreground","background","ready","preparing","receiving","installing","consent","permission","complete","cancelled","error","failed","success","pending","offline","connecting","connected","disconnected","reconnecting","stopped","paused","enabled","disabled","granted","denied","available","unavailable","unchanged","timeout","catalog","authorization","network","watch","helper","dayface","provider","location","complication","gesture","input","stream","session","screen","control","android-debug","snapshot","refresh","package","memory","process","location-fine","location-coarse","install-packages","notification","accessibility","screen-capture","fresh","stale");
    private static final Set<String> NUMBER_FIELDS=set("count","durationMs","bytes","progress","statusCode","sdkInt","memoryBytes","width","height","fps","rttMs","queueDepth","versionCode","helperVersion","faceVersion","dataVersion","droppedEvents","ageMs");
    private static final Set<String> BOOL_FIELDS=set("granted","connected","managed","sourceAllowed");
    private DiagnosticSchema() {}
    private static Set<String> set(String... s){return new HashSet<>(Arrays.asList(s));}
    private static void require(boolean b){if(!b)throw new IllegalArgumentException("Invalid diagnostic schema");}
    private static void fields(JSONObject o,Set<String> expected){
        Set<String> found=new HashSet<>();Iterator<String> it=o.keys();while(it.hasNext())found.add(it.next());require(found.equals(expected));
    }
    public static String uuid(String s){require(UUID.fromString(s).toString().equals(s));return s;}
    private static boolean symbol(String s){return s.length()<=200&&s.matches("[A-Za-z_$][A-Za-z0-9_.$]*");}
    public static JSONObject data(JSONObject d) throws JSONException {
        require(d.length()<=16);
        for(Iterator<String> it=d.keys();it.hasNext();){
            String key=it.next();Object value=d.get(key);
            if(LABEL_FIELDS.contains(key))require(value instanceof String&&LABELS.contains(value));
            else if(NUMBER_FIELDS.contains(key))require(value instanceof Number&&Double.isFinite(((Number)value).doubleValue())&&((Number)value).doubleValue()>=0&&((Number)value).doubleValue()<=MAX_SEQUENCE);
            else if(BOOL_FIELDS.contains(key))require(value instanceof Boolean);
            else if(key.equals("errorType"))require(value instanceof String&&symbol((String)value));
            else if(key.equals("stack")){
                require(value instanceof JSONArray);JSONArray stack=(JSONArray)value;require(stack.length()<=12);
                for(int i=0;i<stack.length();i++){
                    JSONObject f=stack.getJSONObject(i);fields(f,set("class","method","line"));
                    require(symbol(f.getString("class"))&&symbol(f.getString("method"))&&f.getInt("line")>=-1);
                }
            }else throw new IllegalArgumentException("Unregistered diagnostic field");
        }
        return d;
    }
    public static JSONObject event(JSONObject e) throws JSONException {
        require(e.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8).length<=MAX_EVENT_BYTES);
        fields(e,set("id","atUnixMs","elapsedMs","processId","operationId","versionCode","sourceCommit","kind","data"));
        uuid(e.getString("id"));uuid(e.getString("processId"));
        if(!e.isNull("operationId"))uuid(e.getString("operationId"));
        require(e.getLong("atUnixMs")>=0&&e.getLong("elapsedMs")>=0&&KINDS.contains(e.getString("kind")));
        require(e.getLong("versionCode")>0&&e.getLong("versionCode")<=2147483647L);
        require(e.isNull("sourceCommit")||e.getString("sourceCommit").matches("[a-f0-9]{40}"));
        data(e.getJSONObject("data"));return e;
    }
    public static JSONObject report(JSONObject r) throws JSONException {
        fields(r,set("schemaVersion","sdkVersion","packageId","versionCode","sourceCommit","instanceId","reportId","sequence","capturedAtUnixMs","droppedEvents","events"));
        require(r.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8).length<=MAX_BYTES);
        require(r.getInt("schemaVersion")==1&&r.getString("sdkVersion").matches("[0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,4}([-+][A-Za-z0-9._-]{1,32})?"));
        require(r.getString("packageId").matches("[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z][a-zA-Z0-9_]*)+"));
        require(r.getLong("versionCode")>0&&r.getLong("versionCode")<=2147483647L);
        require(r.isNull("sourceCommit")||r.getString("sourceCommit").matches("[a-f0-9]{40}"));
        uuid(r.getString("instanceId"));uuid(r.getString("reportId"));
        require(r.getLong("sequence")>0&&r.getLong("sequence")<=MAX_SEQUENCE&&r.getLong("capturedAtUnixMs")>=0&&r.getLong("droppedEvents")>=0);
        JSONArray es=r.getJSONArray("events");require(es.length()>0&&es.length()<=MAX_EVENTS);Set<String> ids=new HashSet<>();
        for(int i=0;i<es.length();i++)require(ids.add(event(es.getJSONObject(i)).getString("id")));
        return r;
    }
    /** Keep the useful cause/locations without ever reading Throwable messages or file paths. */
    public static JSONObject failure(Throwable failure)throws JSONException{
        Throwable cause=failure;Set<Throwable> seen=java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
        for(int i=0;i<8&&cause.getCause()!=null&&seen.add(cause);i++)cause=cause.getCause();
        String type=cause.getClass().getName();if(!symbol(type))type="java.lang.Throwable";
        JSONArray frames=new JSONArray();JSONObject result=new JSONObject().put("errorType",type).put("stack",frames);
        for(StackTraceElement f:cause.getStackTrace()){
            String method=f.getMethodName().replace("<init>","constructor").replace("<clinit>","initializer");if(!symbol(f.getClassName())||!symbol(method))continue;
            frames.put(new JSONObject().put("class",f.getClassName()).put("method",method).put("line",Math.max(-1,f.getLineNumber())));
            if(result.toString().length()>1000){frames.remove(frames.length()-1);break;}if(frames.length()>=8)break;
        }
        return data(result);
    }
}

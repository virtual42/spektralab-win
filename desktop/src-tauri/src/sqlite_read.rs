//! Windows' SQLite is loaded from System32. Production opens immutable copies
//! read-only; the external database is never handed to SQLite.
#[cfg(windows)]
mod windows {
    use std::{ffi::{c_char,c_int,c_void,CStr,CString},path::Path,ptr};
    use serde_json::{json,Value};
    type Db = *mut c_void;
    type Stmt = *mut c_void;
    #[link(name="kernel32")]
    extern "system" {
        fn LoadLibraryExW(name:*const u16,file:*mut c_void,flags:u32)->*mut c_void;
        fn GetProcAddress(module:*mut c_void,name:*const c_char)->*mut c_void;
        fn FreeLibrary(module:*mut c_void)->i32;
    }
    struct Api {
        module:*mut c_void,
        open:unsafe extern "C" fn(*const c_char,*mut Db,c_int,*const c_char)->c_int,
        close:unsafe extern "C" fn(Db)->c_int,
        prepare:unsafe extern "C" fn(Db,*const c_char,c_int,*mut Stmt,*mut *const c_char)->c_int,
        step:unsafe extern "C" fn(Stmt)->c_int,
        finalize:unsafe extern "C" fn(Stmt)->c_int,
        count:unsafe extern "C" fn(Stmt)->c_int,
        name:unsafe extern "C" fn(Stmt,c_int)->*const c_char,
        kind:unsafe extern "C" fn(Stmt,c_int)->c_int,
        integer:unsafe extern "C" fn(Stmt,c_int)->i64,
        double:unsafe extern "C" fn(Stmt,c_int)->f64,
        text:unsafe extern "C" fn(Stmt,c_int)->*const c_char,
        bytes:unsafe extern "C" fn(Stmt,c_int)->c_int,
        error:unsafe extern "C" fn(Db)->*const c_char,
    }
    impl Api {
        fn load()->Result<Self,String>{
            let name:Vec<u16>="winsqlite3.dll\0".encode_utf16().collect();
            let module=unsafe{LoadLibraryExW(name.as_ptr(),ptr::null_mut(),0x800)}; // LOAD_LIBRARY_SEARCH_SYSTEM32
            if module.is_null(){return Err("Windows SQLite component is unavailable".into())}
            macro_rules! symbol {($n:literal)=>{{
                let p=unsafe{GetProcAddress(module,concat!($n,"\0").as_ptr().cast())};
                if p.is_null(){unsafe{FreeLibrary(module)};return Err(concat!("Missing SQLite function: ",$n).into())}
                unsafe{std::mem::transmute(p)}
            }}}
            Ok(Self{module,open:symbol!("sqlite3_open_v2"),close:symbol!("sqlite3_close_v2"),prepare:symbol!("sqlite3_prepare_v2"),step:symbol!("sqlite3_step"),finalize:symbol!("sqlite3_finalize"),count:symbol!("sqlite3_column_count"),name:symbol!("sqlite3_column_name"),kind:symbol!("sqlite3_column_type"),integer:symbol!("sqlite3_column_int64"),double:symbol!("sqlite3_column_double"),text:symbol!("sqlite3_column_text"),bytes:symbol!("sqlite3_column_bytes"),error:symbol!("sqlite3_errmsg")})
        }
    }
    impl Drop for Api{fn drop(&mut self){unsafe{FreeLibrary(self.module)};}}
    pub struct Reader { db:Db,api:Api }
    impl Reader {
        fn connect(target:&str,flags:i32)->Result<Self,String>{
            let api=Api::load()?;let mut db=ptr::null_mut();let name=CString::new(target).map_err(|e|e.to_string())?;
            if unsafe{(api.open)(name.as_ptr(),&mut db,flags,ptr::null())}!=0 {
                let error=if db.is_null(){"Cannot open snapshot".into()}else{unsafe{CStr::from_ptr((api.error)(db))}.to_string_lossy().into_owned()};
                if !db.is_null(){unsafe{(api.close)(db)};}return Err(error)
            }
            Ok(Self{db,api})
        }
        pub fn open(path:&Path)->Result<Self,String>{
            let raw=path.to_string_lossy().replace('\\',"/");
            let encoded=raw.as_bytes().iter().map(|&b|if b.is_ascii_alphanumeric()||b"/:._-~".contains(&b){(b as char).to_string()}else{format!("%{b:02X}")}).collect::<String>();
            let r=Self::connect(&format!("file:/{encoded}?mode=ro&immutable=1"),1|0x40|0x10000)?;
            r.query("PRAGMA query_only=1")?;Ok(r)
        }
        #[cfg(test)]pub fn create_fixture(path:&Path)->Result<Self,String>{Self::connect(&path.to_string_lossy(),2|4)}
        pub fn query(&self,sql:&str)->Result<Vec<Value>,String>{
            let text=CString::new(sql).map_err(|e|e.to_string())?;let mut stmt=ptr::null_mut();
            if unsafe{(self.api.prepare)(self.db,text.as_ptr(),-1,&mut stmt,ptr::null_mut())}!=0{return Err(unsafe{CStr::from_ptr((self.api.error)(self.db))}.to_string_lossy().into_owned())}
            struct Guard<'a>(Stmt,&'a Api);impl Drop for Guard<'_>{fn drop(&mut self){unsafe{(self.1.finalize)(self.0)};}}
            let _guard=Guard(stmt,&self.api);let mut rows=Vec::new();let mut size=0;
            loop {
                let status=unsafe{(self.api.step)(stmt)};if status==101{break}if status!=100{return Err("SQLite snapshot query failed".into())}
                let mut row=serde_json::Map::new();
                for col in 0..unsafe{(self.api.count)(stmt)}{
                    let name=unsafe{CStr::from_ptr((self.api.name)(stmt,col))}.to_string_lossy().into_owned();
                    let bytes=unsafe{(self.api.bytes)(stmt,col)};if bytes>65536{return Err("Capture One field exceeds 64 KB".into())}size+=bytes.max(0) as usize;
                    let value=match unsafe{(self.api.kind)(stmt,col)}{
                        1=>json!(unsafe{(self.api.integer)(stmt,col)}),2=>json!(unsafe{(self.api.double)(stmt,col)}),
                        3=>{let p=unsafe{(self.api.text)(stmt,col)};if p.is_null(){Value::Null}else{json!(unsafe{CStr::from_ptr(p)}.to_string_lossy())}},_=>Value::Null
                    };row.insert(name,value);
                }
                rows.push(Value::Object(row));if rows.len()>500000||size>64*1024*1024{return Err("Capture One snapshot exceeds import limits".into())}
            }Ok(rows)
        }
    }
    impl Drop for Reader{fn drop(&mut self){unsafe{(self.api.close)(self.db)};}}
}
#[cfg(windows)]pub use windows::Reader;

#[cfg(not(windows))]
pub struct Reader;
#[cfg(not(windows))]
impl Reader {
    pub fn open(_: &std::path::Path)->Result<Self,String>{Err("This Capture One reader currently requires Windows".into())}
    pub fn query(&self,_:&str)->Result<Vec<serde_json::Value>,String>{Err("SQLite unavailable".into())}
}

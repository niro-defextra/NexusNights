#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Signal NVIDIA Optimus & AMD PowerXpress drivers to prefer the discrete GPU.
#[cfg(target_os = "windows")]
#[no_mangle]
pub static NvOptimusEnablement: u32 = 1;

#[cfg(target_os = "windows")]
#[no_mangle]
pub static AmdPowerXpressRequestHighPerformance: i32 = 1;

fn main() {
    #[cfg(target_os = "windows")]
    {
        if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
            unsafe {
                std::env::set_var(
                    "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                    "--force_high_performance_gpu",
                );
            }
        }
    }
    nexusnights_desktop_lib::run()
}

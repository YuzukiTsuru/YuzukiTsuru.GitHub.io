---
title: 'Object Classification and Detection with MobileNet v2 Using OpenCV + NPU on TinyVision V851s'
tags: [SoC, OpenCV]
date: 2024-01-26 00:00:00
---

This post demonstrates object recognition with MobileNet v2 using OpenCV and the NPU on the TinyVision V851s. The previous post covered how to open a camera with OpenCV on TinyVision; this post walks through deploying a trained and converted model onto the NPU for object recognition.

# MobileNet V2

MobileNet V2 is a lightweight convolutional neural network (CNN) architecture designed specifically for real-time image classification and object detection on mobile and embedded devices with constrained compute resources.

Key features and innovations of MobileNet V2 include:

1. Depthwise Separable Convolution: MobileNet V2 decomposes a standard convolution into two steps: depthwise convolution and pointwise convolution. This factorization substantially reduces both computational cost and parameter count, making the model lightweight.

2. Inverted Residuals with Linear Bottlenecks: MobileNet V2 introduces inverted residual blocks with linear bottlenecks to enhance representational capacity. Each block uses a low-dimensional pointwise convolution at its bottleneck and expands channels internally, allowing the network to capture both fine-grained details and global context efficiently.

3. Width Multiplier: MobileNet V2 provides a width multiplier parameter to scale network width according to available compute budgets. Reducing the number of channels per layer further decreases model size and computation to fit different devices and application scenarios.

4. Linear Bottlenecks: To avoid information loss caused by nonlinear activations in low-dimensional spaces, MobileNet V2 applies linear activations at the bottleneck layers of inverted residual blocks, improving convergence speed and stability.

Overall, by combining depthwise separable convolutions, inverted residuals, and width multipliers, MobileNet V2 achieves strong lightweight efficiency and throughput for real-time image classification and object detection on resource-constrained edge devices.

# NPU

The V851s SoC integrates an NPU delivering up to 0.5 TOPS of compute performance, paired with 128 KB of internal high-speed cache for fast data exchange.

## NPU System Architecture

The NPU system architecture is shown below:

![image-20220712100607889](../images/post/2024-01-26-tinyvision-opencv-npu-mobilenet/image-20220712100607889.png)

Upper-layer applications can load models and data onto the NPU for inference, or invoke the software APIs provided by the NPU runtime to execute computations.

The NPU comprises three main components: Programmable Engines (PPU), the Neural Network Engine (NN), and multi-level caches.

The Programmable Engines can be programmed using EVIS hardware acceleration instructions and shader languages, and are also used to implement operations such as activation functions.

The Neural Network Engine consists of the NN core and the Tensor Process Fabric (TPF, abbreviated as Fabric in the diagram). The NN core primarily handles convolution operations, while the Tensor Process Fabric serves as the high-speed data exchange pathway within the NN core. Operators are implemented jointly by the Programmable Engines and the Neural Network Engine.

The NPU supports three data formats: UINT8, INT8, and INT16.

## NPU Model Conversion

The NPU executes a custom model format, meaning trained models cannot be loaded directly onto the NPU for inference. Instead, trained models must be converted into the NPU-specific format.

The NPU model conversion workflow is illustrated below:

![image-20220712113105463](../images/post/2024-01-26-tinyvision-opencv-npu-mobilenet/image-20220712112951142.png)

NPU model conversion consists of three stages: preparation, quantization, and verification.

### Preparation Stage

First, import the trained model using the conversion tool and generate the configuration files.

The tool imports and converts the model into the network graph, weights, and configuration files used by the NPU.

The configuration files describe and specify the input and output parameters of the network, including input/output tensor shapes, normalization coefficients (mean/zero-point), image format, tensor output format, and post-processing settings.

### Quantization Stage

Because trained neural networks are relatively tolerant to reduced numerical precision and noise, parameters can be converted from floating-point to fixed-point via quantization. This provides two key benefits:

(1) Reduced data footprint, enabling the use of smaller memory devices and lowering system cost.

(2) Reduced data volume and fixed-point arithmetic significantly lower compute complexity and increase inference speed.

However, quantization comes with a major drawback: accuracy degradation.

Converting floating-point weights to fixed-point reduces parameter precision. While this is rarely an issue for simple networks, in deep multi-layer or multi-branch networks, small errors accumulated across layers can lead to incorrect final outputs.

Can unquantized floating-point data be used directly? Yes, it can.

However, because the NN core only supports fixed-point operations, floating-point data cannot be dispatched to the NN core and must instead run on the Programmable Engines, which drastically lowers compute efficiency.

In addition, quantization applies not only to model parameters, but also to input and output activations. Without sample inputs, the dynamic range of input and output tensors is unknown. Therefore, representative input samples must be provided for calibration—typically taken from the training dataset, such as sample images.

It is not necessary to feed the entire training dataset into quantization; a few hundred representative images covering all target scenarios are usually sufficient. In theory, adding more calibration samples can improve quantized accuracy, though gains diminish rapidly beyond a certain threshold.

### Verification Stage

Because quantization introduces accuracy loss, the model must be verified at each stage to confirm output consistency.

First, run the unquantized model on an arbitrary sample from the dataset to generate per-layer tensors as Golden tensors. Next, run pre-inference with the quantized model on the exact same input and compare its per-layer output tensors against the Golden tensors.

If the discrepancy is large, try changing the quantization model or quantization scheme. If the discrepancy is small, proceed with IDE simulation or deploy directly to the V851s for on-device testing.

On-device testing also outputs tensor data; compare each layer's output against the Golden tensors, and once the discrepancy is within tolerance, the model is ready to be integrated into the application.

## NPU Development Workflow

The end-to-end NPU development workflow is shown below:

![image-20240126194601436](../images/post/2024-01-26-tinyvision-opencv-npu-mobilenet/image-20240126194601436.png)

### Model Training

During model training, select an appropriate framework (such as Caffe or TensorFlow) based on project requirements and train on your dataset to obtain a pre-trained model, or use an existing publicly available pre-trained model. The V851s NPU supports over 90 public models across classification, detection, tracking, face analysis, pose estimation, segmentation, depth estimation, speech, and pixel processing.

### Model Conversion

During model conversion, use Acuity Toolkit to convert the pre-trained model and a small set of calibration data into an NBG file usable by the NPU.
The typical steps are:

1. Model import: generate the network architecture file, network weights file, input description file, and output description file.
2. Model quantization: generate the quantization specification file and entropy file, with options to switch quantization methods.
3. Simulation inference: compare the similarity between floating-point and quantized simulation results layer by layer to evaluate whether quantized accuracy meets requirements.
4. Model export: generate edge-side code and the `\*.nb` file, with options to edit the output description file to configure post-processing nodes and related settings.

### Model Deployment and Application Development

During model deployment, applications are built on top of the VIPLite API to implement the target business logic.

# Source Code Walkthrough

The complete source code is open-sourced on GitHub: https://github.com/YuzukiHD/TinyVision/tree/main/tina/openwrt/package/thirdparty/vision/opencv_camera_mobilenet_v2_ssd/src

## MobileNet v2 Pre-processing

```c
void get_input_data(const cv::Mat& sample, uint8_t* input_data, int input_h, int input_w, const float* mean, const float* scale){
    cv::Mat img;
    if (sample.channels() == 1)
        cv::cvtColor(sample, img, cv::COLOR_GRAY2RGB);
    else
        cv::cvtColor(sample, img, cv::COLOR_BGR2RGB);
    cv::resize(img, img, cv::Size(input_h, input_w));
    uint8_t* img_data = img.data;
    /* nhwc to nchw */
    for (int h = 0; h < input_h; h++) {
        for (int w = 0; w < input_w; w++) {
            for (int c = 0; c < 3; c++) {
                int in_index = h * input_w * 3 + w * 3 + c;
                int out_index = c * input_h * input_w + h * input_w + w;
                input_data[out_index] = (uint8_t)(img_data[in_index]);	//uint8
            }
        }
    }
}

uint8_t *mbv2_ssd_preprocess(const cv::Mat& sample, int input_size, int img_channel) {
	const float mean[3] = {127, 127, 127};
	const float scale[3] = {0.0078125, 0.0078125, 0.0078125};
	int img_size = input_size * input_size * img_channel;
	uint8_t *tensor_data = NULL;
	tensor_data = (uint8_t *)malloc(1 * img_size * sizeof(uint8_t));
	get_input_data(sample, tensor_data, input_size, input_size, mean, scale);
    return tensor_data;
}
```

This C++ snippet pre-processes an input image for inference with the MobileNet V2 SSD object detection model.

1. `get_input_data` function:
   - Pre-processes the input image into the format expected by MobileNet V2 SSD.
   - First, converts the channel layout to match model requirements (RGB).
   - Then, resizes the image to the specified input dimensions (`input_h * input_w`).
   - Finally, rearranges the pixel data from NHWC into NCHW layout in the `input_data` buffer for model input.

2. `mbv2_ssd_preprocess` function:
   - Wraps the MobileNet V2 SSD pre-processing pipeline and returns the prepared buffer.
   - Defines per-channel `mean` and `scale` values.
   - Computes the total input buffer size and allocates memory for the pre-processed data.
   - Calls `get_input_data` to populate `tensor_data` and returns the pointer.

In short, this code converts the input image into the memory layout expected by MobileNet V2 SSD. Note that `tensor_data` must be freed after inference to prevent memory leaks.

### MobileNet v2 Post-processing

The post-processing stage is split into two parts:

```cpp
// Comparator function to sort Bbox_t objects by score
bool comp(const Bbox_t &a, const Bbox_t &b) {
    return a.score > b.score;
}

// Compute the intersection area between two bounding boxes
static inline float intersection_area(const Bbox_t& a, const Bbox_t& b) {
    // Represent boxes as cv::Rect_<float> objects
    cv::Rect_<float> rect_a(a.xmin, a.ymin, a.xmax-a.xmin, a.ymax-a.ymin);
    cv::Rect_<float> rect_b(b.xmin, b.ymin, b.xmax-b.xmin, b.ymax-b.ymin);

    // Compute the intersection of the two rectangles
    cv::Rect_<float> inter = rect_a & rect_b;

    // Return the intersection area
    return inter.area();
}

// Non-Maximum Suppression (NMS)
static void nms_sorted_bboxes(const std::vector<Bbox_t>& bboxs, std::vector<int>& picked, float nms_threshold) {
    picked.clear();
    const int n = bboxs.size();

    // Create a vector to store the area of each box
    std::vector<float> areas(n);

    // Compute and store the area of each box
    for (int i = 0; i < n; i++){
        areas[i] = (bboxs[i].xmax - bboxs[i].xmin) * (bboxs[i].ymax - bboxs[i].ymin);
    }

    // Iterate over every box
    for (int i = 0; i < n; i++) {
        const Bbox_t& a = bboxs[i];
        int keep = 1;

        // Iterate over already selected boxes
        for (int j = 0; j < (int)picked.size(); j++) {
            const Bbox_t& b = bboxs[picked[j]];

            // Compute intersection and union areas
            float inter_area = intersection_area(a, b);
            float union_area = areas[i] + areas[picked[j]] - inter_area;

            // Compute Intersection over Union (IoU)
            if (inter_area / union_area > nms_threshold)
                keep = 0; // Discard box if IoU exceeds the threshold
        }

        // Keep the box if it passes the check and append its index
        if (keep)
            picked.push_back(i);
    }
}
```

This snippet implements Non-Maximum Suppression (NMS), commonly used in object detection. `comp` sorts `Bbox_t` entries in descending order of confidence score. `intersection_area` computes the overlapping area between two boxes. `nms_sorted_bboxes` takes a score-sorted vector `bboxs`, an empty integer vector `picked` to hold retained indices, and an overlap threshold `nms_threshold`.

The algorithm proceeds as follows:

1. Clear the output `picked` vector.
2. Retrieve the box count `n` and allocate an `areas` vector for box areas.
3. Compute and store each box's area in `areas`.
4. Iterate through each box and evaluate IoU against already retained boxes; discard the box if IoU exceeds the threshold.
5. Otherwise, keep the box and append its index to `picked`.
6. Upon completion, `picked` contains the indices of all retained bounding boxes.

This removes heavily overlapping duplicate detections while preserving the highest-scoring box.

```c
cv::Mat detect_ssd(const cv::Mat& bgr, float **output) {
    // Define thresholds and constants
    float iou_threshold = 0.45;
    float conf_threshold = 0.5;
    const int inputH = 300;
    const int inputW = 300;
    const int outputClsSize = 21;
#if MBV2_SSD
    int output_dim_1 = 3000;
#else
    int output_dim_1 = 8732;
#endif

    // Compute output buffer sizes
    int size0 = 1 * output_dim_1 * outputClsSize;
    int size1 = 1 * output_dim_1 * 4;

    // Convert output arrays to vectors
    std::vector<float> scores_data(output[0], &output[0][size0-1]);
    std::vector<float> boxes_data(output[1], &output[1][size1-1]);

    // Get pointers to scores and bounding boxes
    const float* scores = scores_data.data();
    const float* bboxes = boxes_data.data();

    // Compute scaling factors
    float scale_w = bgr.cols / (float)inputW;
    float scale_h = bgr.rows / (float)inputH;
    bool pass = true;

    // Create vector to hold detection results
    std::vector<Bbox_t> BBox;

    // Iterate over each candidate box
    for(int i = 0; i < output_dim_1; i++) {
        std::vector<float> conf;
        // Collect confidence scores across all classes for this box
        for(int j = 0; j < outputClsSize; j++) {
            conf.emplace_back(scores[i * outputClsSize + j]);
        }
        // Find the class with the highest confidence
        int max_index = std::max_element(conf.begin(), conf.end()) - conf.begin();
        // Select the box if it is not background and exceeds the confidence threshold
        if (max_index != 0) {
            if(conf[max_index] < conf_threshold)
                continue;
            Bbox_t b;
            // Compute box coordinates and dimensions using scaling factors
            int left = bboxes[i * 4] * scale_w * 300;
            int top = bboxes[i * 4 + 1] * scale_h * 300;
            int right = bboxes[ i * 4 + 2] * scale_w * 300;
            int bottom = bboxes[i * 4 + 3] * scale_h * 300;
            // Clamp coordinates to image bounds
            b.xmin = std::max(0, left);
            b.ymin = std::max(0, top);
            b.xmax = right;
            b.ymax = bottom;
            b.score = conf[max_index];
            b.cls_idx = max_index;
            BBox.emplace_back(b);
        }
        conf.clear();
    }

    // Sort boxes by confidence score
    std::sort(BBox.begin(), BBox.end(), comp);

    // Apply NMS to obtain indices of retained boxes
    std::vector<int> keep_index;
    nms_sorted_bboxes(BBox, keep_index, iou_threshold);

    // Create vector to store bounding box rectangles
    std::vector<cv::Rect> bbox_per_frame;

    // Draw bounding boxes and labels for retained detections
    for(int i = 0; i < keep_index.size(); i++) {
        int left = BBox[keep_index[i]].xmin;
        int top = BBox[keep_index[i]].ymin;
        int right = BBox[keep_index[i]].xmax;
        int bottom = BBox[keep_index[i]].ymax;
        int width = right - left;
        int height = bottom - top;
        int center_x = left + width / 2;
        cv::rectangle(bgr, cv::Point(left, top), cv::Point(right, bottom), cv::Scalar(0, 0, 255), 1);
        char text[256];
        sprintf(text, "%s %.1f%%", class_names[BBox[keep_index[i]].cls_idx], BBox[keep_index[i]].score * 100);
        cv::putText(bgr, text, cv::Point(left, top), cv::FONT_HERSHEY_COMPLEX, 1, cv::Scalar(0, 255, 255), 1, 8, 0);
        bbox_per_frame.emplace_back(left, top, width, height);
    }

    // Return the annotated image
    return bgr;
}
```

This function parses the raw SSD model output tensors, filters detections by confidence, applies NMS, and renders bounding boxes and labels onto the image.

Specifically, the steps are:

1. Define thresholds and constants, including the IoU threshold (`iou_threshold`), confidence threshold (`conf_threshold`), model input dimensions (`inputH`, `inputW`), class count (`outputClsSize`), and output anchor count (`output_dim_1`).
2. Compute buffer sizes for class scores (`size0`) and bounding box coordinates (`size1`).
3. Wrap the output arrays into `std::vector<float>` (`scores_data` and `boxes_data`).
4. Obtain raw pointers `scores` and `bboxes`.
5. Compute horizontal and vertical scaling factors from the model input size to the image dimensions.
6. Allocate a `BBox` vector of `Bbox_t` to store valid detections.
7. Iterate through all `output_dim_1` candidate boxes.
8. Extract the per-class confidence scores into `conf`.
9. Find the class index `max_index` with the highest confidence.
10. Keep the box if it is not the background class (`max_index != 0`) and meets `conf_threshold`.
11. Scale the normalized box coordinates to pixel coordinates (`left`, `top`, `right`, `bottom`).
12. Clamp coordinates against image bounds and populate a `Bbox_t` struct `b` with coordinates, score, and class index.
13. Append `b` to `BBox`.
14. Clear `conf` for the next iteration.
15. Sort all candidate boxes in descending order of confidence score.
16. Run `nms_sorted_bboxes` to filter out overlapping boxes and record surviving indices in `keep_index`.
17. Iterate over `keep_index` to render each surviving detection.
18. Draw the bounding rectangle and overlay the class name and confidence percentage.
19. Record the box rectangle (`left`, `top`, `width`, `height`) in `bbox_per_frame`.
20. Return the annotated `cv::Mat` image.

Note that drawing uses OpenCV's `cv::rectangle()` for bounding boxes and `cv::putText()` for class labels and confidence scores.

## Querying Framebuffer Display Parameters

```c
// Framebuffer info struct, including bits per pixel and virtual resolution
struct framebuffer_info {
    uint32_t bits_per_pixel;
    uint32_t xres_virtual;
};

// Query framebuffer parameters given a device path
struct framebuffer_info get_framebuffer_info(const char* framebuffer_device_path)
{
    struct framebuffer_info info;
    struct fb_var_screeninfo screen_info;
    int fd = -1;

    // Open the framebuffer device
    fd = open(framebuffer_device_path, O_RDWR);

    // If opened successfully, query screen info via ioctl
    if (fd >= 0) {
        if (!ioctl(fd, FBIOGET_VSCREENINFO, &screen_info)) {
            info.xres_virtual = screen_info.xres_virtual;   // Virtual horizontal resolution
            info.bits_per_pixel = screen_info.bits_per_pixel;   // Bits per pixel
        }
    }

    return info;
};
```

This snippet queries the display framebuffer configuration:

1. `framebuffer_info` holds the framebuffer's bits per pixel and virtual horizontal resolution.
2. `get_framebuffer_info` opens the specified framebuffer device node, calls `ioctl` with `FBIOGET_VSCREENINFO` to populate `fb_var_screeninfo`, and returns the extracted `framebuffer_info` struct.

## Signal Handler

Registering a signal handler ensures the camera is released cleanly upon `Ctrl-C`, preventing the device from remaining locked on subsequent runs.

```c++
/* Signal handler */
static void terminate(int sig_no)
{
    printf("Got signal %d, exiting ...\n", sig_no);
    cap.release();
    exit(1);
}

static void install_sig_handler(void)
{
    signal(SIGBUS, terminate); // Bus error (invalid memory access)
    signal(SIGFPE, terminate); // Floating-point exception
    signal(SIGHUP, terminate); // Terminal hangup
    signal(SIGILL, terminate); // Illegal instruction
    signal(SIGINT, terminate); // Interrupt signal
    signal(SIGIOT, terminate); // IOT trap
    signal(SIGPIPE, terminate); // Broken pipe
    signal(SIGQUIT, terminate); // Quit signal
    signal(SIGSEGV, terminate); // Segmentation fault (invalid memory reference)
    signal(SIGSYS, terminate); // Bad system call
    signal(SIGTERM, terminate); // Termination signal
    signal(SIGTRAP, terminate); // Trace/breakpoint trap
    signal(SIGUSR1, terminate); // User-defined signal 1
    signal(SIGUSR2, terminate); // User-defined signal 2
}
```

These two functions configure process signal handling:

- `static void terminate(int sig_no)`: Signal handler callback.
  - `int sig_no`: Received signal number.
  - `printf("Got signal %d, exiting ...\n", sig_no);`: Logs the signal number.
  - `cap.release();`: Releases the OpenCV video capture object.
  - `exit(1);`: Terminates the process.
- `static void install_sig_handler(void)`: Registers `terminate` as the handler across `SIGBUS`, `SIGFPE`, `SIGHUP`, `SIGILL`, `SIGINT`, `SIGIOT`, `SIGPIPE`, `SIGQUIT`, `SIGSEGV`, `SIGSYS`, `SIGTERM`, `SIGTRAP`, `SIGUSR1`, and `SIGUSR2`.

Whenever any of these signals is raised, `terminate` is invoked to release the camera capture handle cleanly before exiting.

## Main Loop

```cpp
int main(int argc, char *argv[])
{
    const int frame_width = 480; // Video frame width
    const int frame_height = 480; // Video frame height
    const int frame_rate = 30; // Video frame rate

    char* nbg = "/usr/lib/model/mobilenet_v2_ssd.nb"; // Model file path

    install_sig_handler(); // Install signal handlers

    framebuffer_info fb_info = get_framebuffer_info("/dev/fb0"); // Query framebuffer info

    cap.open(0); // Open video device

    if (!cap.isOpened()) {
        std::cerr << "Could not open video device." << std::endl; // Print error and exit if opening fails
        return 1;
    }

    std::cout << "Successfully opened video device." << std::endl; // Log successful device open
    cap.set(cv::CAP_PROP_FRAME_WIDTH, frame_width); // Set frame width
    cap.set(cv::CAP_PROP_FRAME_HEIGHT, frame_height); // Set frame height
    cap.set(cv::CAP_PROP_FPS, frame_rate); // Set frame rate
    std::ofstream ofs("/dev/fb0"); // Open framebuffer device file
    cv::Mat frame; // Mat object to store captured frames

    awnn_init(7 * 1024 * 1024); // Initialize the AWNN library
    Awnn_Context_t *context = awnn_create(nbg); // Create AWNN context
    if (NULL == context){
        std::cerr << "fatal error, awnn_create failed." << std::endl; // Log fatal error and return if context creation fails
        return -1;
    }
    /* copy input */
    uint32_t input_width = 300; // Model input width
    uint32_t input_height = 300; // Model input height
    uint32_t input_depth = 3; // Input image channels
    uint32_t sz = input_width * input_height * input_depth; // Total input data size

    uint8_t* plant_data = NULL; // Input tensor buffer pointer, initialized to NULL

    while (true) {
    // Capture one frame from the video device
    cap >> frame;

    // Verify 8-bit depth and 3 color channels
    if (frame.depth() != CV_8U) {
        std::cerr << "不是8位每像素和通道。" << std::endl;
    } else if (frame.channels() != 3) {
        std::cerr << "不是3个通道。" << std::endl;
    } else {
        // Transpose and flip to correct image orientation
        cv::transpose(frame, frame);
        cv::flip(frame, frame, 0);

        // Resize to model input dimensions
        cv::resize(frame, frame, cv::Size(input_width, input_height));

        // Pre-process for MobileNetV2 SSD
        plant_data = mbv2_ssd_preprocess(frame, input_width, input_depth);

        // Set AWNN input buffer
        uint8_t *input_buffers[1] = {plant_data};
        awnn_set_input_buffers(context, input_buffers);

        // Run AWNN inference
        awnn_run(context);

        // Retrieve output buffers from AWNN context
        float **results = awnn_get_output_buffers(context);

        // Run SSD post-processing and draw detections
        frame = detect_ssd(frame, results);

        // Resize to display resolution
        cv::resize(frame, frame, cv::Size(DISPLAY_X, DISPLAY_Y));

        // Retrieve framebuffer width and bit depth
        int framebuffer_width = fb_info.xres_virtual;
        int framebuffer_depth = fb_info.bits_per_pixel;

        // Convert image to match framebuffer pixel format
        cv::Size2f frame_size = frame.size();
        cv::Mat framebuffer_compat;
        switch (framebuffer_depth) {
            case 16:
                // Convert BGR to BGR565 for 16-bit framebuffer
                cv::cvtColor(frame, framebuffer_compat, cv::COLOR_BGR2BGR565);

                // Write converted image to framebuffer
                for (int y = 0; y < frame_size.height; y++) {
                    ofs.seekp(y * framebuffer_width * 2);
                    ofs.write(reinterpret_cast<char*>(framebuffer_compat.ptr(y)), frame_size.width * 2);
                }
                break;
            case 32:
                // Split BGR channels and append an alpha channel for 32-bit framebuffer
                std::vector<cv::Mat> split_bgr;
                cv::split(frame, split_bgr);
                split_bgr.push_back(cv::Mat(frame_size, CV_8UC1, cv::Scalar(255)));
                cv::merge(split_bgr, framebuffer_compat);

                // Write converted image to framebuffer
                for (int y = 0; y < frame_size.height; y++) {
                    ofs.seekp(y * framebuffer_width * 4);
                    ofs.write(reinterpret_cast<char*>(framebuffer_compat.ptr(y)), frame_size.width * 4);
                }
                break;
            default:
                std::cerr << "不支持的帧缓冲区位深度。" << std::endl;
        }

        // Free memory allocated for plant_data
        free(plant_data);
    }
}
```

The `main` function sets up the capture, NPU runtime, and display pipeline:

1. Defines the capture width, height, and frame rate.
2. Specifies the NBG model file path.
3. Installs the signal handlers.
4. Queries framebuffer parameters from `/dev/fb0`.
5. Opens the camera device and configures resolution and frame rate.
6. Opens `/dev/fb0` as an output stream.
7. Initializes the AWNN library with a 7 MB memory pool.
8. Creates the AWNN inference context from the `.nb` model.
9. Sets the model input dimensions (`300 x 300 x 3`) and computes total input size.
10. Declares the input tensor buffer pointer `plant_data`.
11. Enters the main loop to capture, process, infer, and render frames continuously.

Inside the main loop, each iteration executes the following sequence:

1. Capture a frame from `cap` into `frame`.
2. Validate that the frame has 8-bit unsigned depth (`CV_8U`) and 3 channels; log an error otherwise.
3. Transpose and flip the image to adjust orientation.
4. Resize the frame to the model input width and height.
5. Call `mbv2_ssd_preprocess` and store the resulting buffer in `plant_data`.
6. Bind `plant_data` as the AWNN context input buffer.
7. Execute NPU inference with `awnn_run`.
8. Post-process the outputs with `detect_ssd` to draw bounding boxes and labels onto `frame`.
9. Resize the annotated frame to the target display resolution (`DISPLAY_X` by `DISPLAY_Y`).
10. Convert the pixel format based on the framebuffer bit depth (`BGR565` for 16-bit or `BGRA` for 32-bit) and write it row by row to `/dev/fb0`.
11. Free `plant_data`.
12. Repeat from step 1 for the next frame.

## Result

![image-20240126200516520](../images/post/2024-01-26-tinyvision-opencv-npu-mobilenet/image-20240126200516520.png)
